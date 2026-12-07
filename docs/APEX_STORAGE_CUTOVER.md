# Apex production storage cutover

The Hostinger deployment is linked to `main`. Pause automatic deployment in hPanel before changing `main`. Check the live Node process's `DATA_DIR` and Node version. The systemd deployment sets its persistent directory to `/var/lib/xaucloud-apex`. The Hostinger runtime may use a different path. Use the actual persistent directory, a backup destination outside it, and Node 22.18 or newer.

1. Stop every Apex process and worker with access to that directory and keep the old release stopped. Confirm in the supervisor that every replica is stopped and automatic restart is disabled for the cutover. Old releases write JSON independently of the SQLite transaction locks. The backup verifier detects differences between scans, so the writers must remain stopped throughout the backup and migration.
2. Make the backup and verify the original bytes and file modes against the copy. Run the commands from the new checkout on the production host, using the service account or equivalent storage permissions. The backup destination's parent directory must already exist. Keep the completed private backup in the host's protected backup storage.

   ```sh
   node scripts/backup-apex-runtime.mjs "$APEX_DATA" "$APEX_CUTOVER_BACKUP"
   node scripts/backup-apex-runtime.mjs "$APEX_DATA" "$APEX_CUTOVER_BACKUP" --verify
   ```

   Record the file count, byte count and published native release checksum from the result. The backup captures the entire persistent directory, including JSON, ledgers, releases, notification subscriptions, AI state and pending synchronization files. The manifest is published only after the backup and source agree.
3. Import the verified data while Apex is still stopped. Preserve the original JSON and keep the SQLite database on the same host-local persistent filesystem for all Apex processes.

   ```sh
   node scripts/migrate-license-store.mjs "$APEX_DATA" "$APEX_CUTOVER_BACKUP"
   ```

4. Record the license and configuration counts and integrity result. Check that the same host-local persistent directory is attached to the new release. Deploy the tested commit and start only the new Apex processes against it. Check production health, authenticated Admin health, the v4.116 endpoint contract using an isolated demo license, and the downloaded release checksum through an authenticated customer session. Re-enable automatic deployment after verifying the cutover.

If the import or release check fails before the new service accepts writes, keep the new release stopped. The preserved source files and complete backup allow the previous release to resume after checking the source. Once the new release accepts writes, retain the SQLite database and its WAL together. An old release reads the pre-cutover JSON and would overlook changes made in SQLite. Stop writers and reconcile those changes before an application rollback to a JSON-era release.
