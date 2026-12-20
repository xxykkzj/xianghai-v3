-- A timeout can be reviewed before the sole physical report arrives. Preserve that decision when reviewing new evidence.
ALTER TABLE device_command_reconciliation ADD COLUMN after_report boolean;
DROP INDEX device_command_reconciliation_reissue_once;
CREATE UNIQUE INDEX device_command_reconciliation_reissue_once
 ON device_command_reconciliation(command_id, (coalesce(after_report, false)))
 WHERE decision='ALLOW_REISSUE';
