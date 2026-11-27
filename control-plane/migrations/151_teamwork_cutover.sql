-- Archive Preview tables independently of the operational workspace lifecycle.
-- The cutover runbook stops Preview writers before this transaction.
LOCK TABLE public.teamwork_tasks, public.teamwork_participants, public.teamwork_sessions
  IN ACCESS EXCLUSIVE MODE;

CREATE SCHEMA teamwork_preview_archive;
REVOKE ALL ON SCHEMA teamwork_preview_archive FROM PUBLIC;

CREATE TABLE teamwork_preview_archive.tasks AS TABLE public.teamwork_tasks;
CREATE TABLE teamwork_preview_archive.participants AS TABLE public.teamwork_participants;
CREATE TABLE teamwork_preview_archive.sessions AS TABLE public.teamwork_sessions;
REVOKE ALL ON ALL TABLES IN SCHEMA teamwork_preview_archive FROM PUBLIC;

DROP TABLE public.teamwork_participants, public.teamwork_sessions, public.teamwork_tasks;
