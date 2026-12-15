-- Decision-support fields are pinned on the report, independently of its
-- catalog release. The projector must reconstruct their historical definitions.
grant select (id, definition) on catalog.decision_support_definition to open_triage_projector;
