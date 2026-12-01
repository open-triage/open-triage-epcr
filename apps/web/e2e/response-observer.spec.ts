import { test, type Request } from '@playwright/test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { observeJsonResponse } from '../../api/tests/fixtures/response-observer.mjs';

test('a real aborted streamed body cannot hide the required completed current JSON and UI result',async({page})=>{
 let held:ServerResponse|undefined;
 const server=createServer((req,res)=>{
  if(req.url?.startsWith('/api/eps')){
   res.setHeader('Content-Type','application/json');
   if(req.url.includes('attempt=cancelled')){held=res;res.writeHead(200);res.flushHeaders();res.write('{"status":');return;}
   res.end(JSON.stringify({status:'no-match',context:{binding:'current'}}));return;
  }
  res.end('<html><body><output id="result"></output></body></html>');
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 try{
  const origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;await page.goto(origin);
  const observed=await observeJsonResponse(page,{label:'real aborted fixture',
   matchesRequest:(value:Request)=>value.method()==='GET'&&new URL(value.url()).pathname==='/api/eps'&&new URL(value.url()).origin===origin,
   scope:async()=> (value:Request)=>new URL(value.url()).searchParams.get('binding')==='current',
   verify:(body:unknown)=>{const value=body as {status?:unknown;context?:{binding?:unknown}};assert.equal(value.status,'no-match');assert.equal(value.context?.binding,'current');},timeout:10000,
   action:async()=>{
    const headers=page.waitForResponse(value=>value.url().includes('attempt=cancelled'));
    await page.evaluate(()=>{
     const state=window as Window & {fixtureAbort?:AbortController;fixtureWasAborted?:boolean};state.fixtureAbort=new AbortController();
     void fetch('/api/eps?binding=current&attempt=cancelled',{signal:state.fixtureAbort.signal}).then(value=>value.json()).catch(()=>{state.fixtureWasAborted=true;});
    });
    await headers;
    await page.evaluate(()=>{
     (window as Window & {fixtureAbort?:AbortController}).fixtureAbort!.abort();
     void fetch('/api/eps?binding=current&attempt=complete').then(value=>value.json()).then(value=>{document.getElementById('result')!.textContent=value.status;});
    });
   }});
  assert.equal(observed.diagnostics.completed,1);
  await page.waitForFunction(()=>(window as Window & {fixtureWasAborted?:boolean}).fixtureWasAborted&&document.getElementById('result')?.textContent==='no-match');
 }finally{held?.destroy();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('a directory reload ignores the discarded previous document body and reads the new document response', async ({ page }) => {
  let documentsServed = 0, held: ServerResponse | undefined;
  const server = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    if (request.url === '/api/reports/open') {
      response.setHeader('Content-Type', 'application/json');
      if (documentsServed === 1) { held = response; response.writeHead(200); response.flushHeaders(); response.write('{"openCalls":'); return; }
      response.end(JSON.stringify({ openCalls: [{ reportId: 'current-report', callNumber: 'CURRENT' }] })); return;
    }
    if (request.url === '/') documentsServed++;
    response.setHeader('Content-Type', 'text/html');
    response.end(`<html><body><output id="result"></output>${documentsServed > 1 ? `<script>fetch('/api/reports/open').then(response=>response.json()).then(body=>document.getElementById('result').textContent=body.openCalls[0].callNumber)</script>` : ''}</body></html>`);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await page.goto(origin);
    const observed = await observeJsonResponse(page, {
      label: 'directory after navigation',
      matchesRequest: request => request.method() === 'GET' && request.url() === `${origin}/api/reports/open`,
      scope: () => () => true,
      verify: body => assert.deepEqual(body, { openCalls: [{ reportId: 'current-report', callNumber: 'CURRENT' }] }),
      action: async () => {
        const headers = page.waitForResponse(response => response.url() === `${origin}/api/reports/open`);
        await page.evaluate(() => { void fetch('/api/reports/open').then(response => response.json()).catch(() => undefined); });
        await headers;
        await page.reload();
      },
      timeout: 10_000,
    });
    assert.equal(observed.diagnostics.completed, 1);
    assert(observed.diagnostics.navigated + observed.diagnostics.cancelled > 0);
    await page.waitForFunction(() => document.getElementById('result')?.textContent === 'CURRENT');
  } finally {
    held?.destroy(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
