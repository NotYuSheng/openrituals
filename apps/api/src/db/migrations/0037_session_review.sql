-- What the sprint session's Review records (#236): deviations from the requirements, tickets
-- flagged for refinement, feedback taken, and follow-ups with owners and dates.
alter table sprint_sessions add column review jsonb not null
  default '{"deviations": {}, "flags": [], "feedback": [], "followups": []}';
