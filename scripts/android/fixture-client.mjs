import https from 'node:https';
import { X509Certificate } from 'node:crypto';

/** No pooled sockets: synchronous adb instrumentation can outlive the API's keep-alive deadline. */
export function fixtureApi(fixture, ca, path, method = 'GET', body, headers = {}) {
  const origin = new URL(fixture.origin);
  if (origin.protocol !== 'https:' || origin.origin !== fixture.origin || !Number.isInteger(fixture.port) ||
      fixture.port < 1 || fixture.port > 65535 || Object.keys(headers).some(key => /^(host|origin)$/i.test(key)))
    throw new Error('Invalid Android fixture endpoint');
  // Parse only the public CA certificate. Never forward a file buffer or
  // unrelated PEM blocks to the HTTP client.
  const certificate = ca === undefined ? undefined : new X509Certificate(ca);
  if (certificate && !certificate.ca) throw new Error('Expected an Android fixture CA');
  const encodedBody = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolveRequest, reject) => {
    const request = https.request({ hostname: '127.0.0.1', port: fixture.port, path: `/api/${path}`, method, ca: certificate?.toString(), agent: false,
      headers: { Origin: origin.origin, Host: origin.host, ...headers, ...(encodedBody === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(encodedBody) }) } }, response => {
      let encoded = ''; response.setEncoding('utf8'); response.on('data', chunk => { encoded += chunk; });
      response.on('error', reject);
      response.on('end', () => {
        try { resolveRequest({ status: response.statusCode, headers: response.headers, body: encoded ? JSON.parse(encoded) : null }); }
        catch (error) { reject(error); }
      });
    });
    request.on('error', reject); request.end(encodedBody);
  });
}
