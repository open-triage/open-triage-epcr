-- Delete dependent rows while their report and Review item still exist so
-- the append-only triggers can resolve and verify the scoped deletion marker.
-- Only the two authorized paths below may call this owner-private helper.
create function retention.delete_report_review_dependencies(candidate_report_id uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  delete from clinical.review_retrospective_report where report_id=candidate_report_id;
  delete from clinical.review_comment where item_id in (select id from clinical.review_item where report_id=candidate_report_id);
  delete from clinical.review_amendment_decision where item_id in (select id from clinical.review_item where report_id=candidate_report_id);
  delete from clinical.review_progress_history where item_id in (select id from clinical.review_item where report_id=candidate_report_id);
  delete from clinical.review_overdue_history where item_id in (select id from clinical.review_item where report_id=candidate_report_id);
  delete from clinical.review_assignment_history where item_id in (select id from clinical.review_item where report_id=candidate_report_id);
  delete from clinical.review_item_evidence where item_id in (select id from clinical.review_item where report_id=candidate_report_id);
  delete from clinical.review_item where report_id=candidate_report_id;
  delete from clinical.review_evaluation where report_id=candidate_report_id;
  delete from clinical.review_work where report_id=candidate_report_id;
end;
$$;
revoke all on function retention.delete_report_review_dependencies(uuid) from public;

-- Preserve the existing scheduled purge's tombstone and expiry checks.
create or replace function retention.delete_expired_report_review(candidate_report_id uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if not exists (select 1 from clinical.report r
    join clinical_audit.synthetic_purge_tombstone t on t.record_id=r.id and t.record_type='report'
    where r.id=candidate_report_id and r.synthetic and r.synthetic_generated_by is not null
      and r.expires_at<=t.purged_at
      and r.id::text=current_setting('open_triage.synthetic_purge_report',true)) then
    raise exception 'Review cleanup requires an authorized synthetic report purge';
  end if;
  perform retention.delete_report_review_dependencies(candidate_report_id);
end;
$$;

-- The API cannot delete Review history directly. A before-delete trigger runs
-- only for the specific generated draft locked by the existing delete workflow.
create function retention.delete_draft_review_dependencies()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'draft' and old.synthetic and old.synthetic_generated_by is not null
     and old.id::text = current_setting('open_triage.prototype_delete_report', true)
     and not exists (select 1 from clinical.signed_snapshot where report_id = old.id) then
    perform retention.delete_report_review_dependencies(old.id);
  end if;
  return old;
end;
$$;
revoke all on function retention.delete_draft_review_dependencies() from public;

create trigger report_delete_draft_review_dependencies
before delete on clinical.report
for each row execute function retention.delete_draft_review_dependencies();
