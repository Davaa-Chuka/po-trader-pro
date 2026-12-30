// Only the known pre-receipt schema is migrated. Never use --accept-data-loss.
// Run at process startup, before the engine starts; every existing row is retained.
import { Database } from 'bun:sqlite';
import { existsSync, lstatSync, readFileSync, openSync, closeSync, fsyncSync, unlinkSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
const migrationDir = resolve('prisma', 'migrations', '2026122902_receipts');
const url = process.env.DATABASE_URL;
if (!url?.startsWith('file:'))
    throw Error('Expected local SQLite DATABASE_URL');
const dbPart = url.slice(5).split('?')[0];
if (!dbPart || dbPart === ':memory:' || dbPart.includes('%') || dbPart.includes('#'))
    throw Error('Unsupported SQLite filename');
const file = resolve('prisma', dbPart);
if (!existsSync(file)) {
    console.log('No existing SQLite file; standard Prisma initialization will create it.');
    process.exit(0);
}
if (!lstatSync(file).isFile())
    throw Error('SQLite path must be a regular file');
const knownTables = ['BotConfig', 'Trade', 'Signal', 'Strategy'];
function userObjects(db) {
    return db.query(`SELECT name,type FROM sqlite_master
    WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name`).all();
}
function columns(db, table) {
    return db.query(`PRAGMA table_info("${table}")`).all();
}
function shape(db) {
    return JSON.stringify({ objects: userObjects(db), tables: knownTables.map(table => ({
            table, columns: columns(db, table), indexes: db.query(`PRAGMA index_list("${table}")`).all(),
            foreignKeys: db.query(`PRAGMA foreign_key_list("${table}")`).all(),
        })) });
}
function counts(db) {
    return knownTables.map(name => Number(db.query(`SELECT count(*) AS count FROM "${name}"`).get()?.count));
}
function healthy(db) {
    return db.query('PRAGMA integrity_check').all().every(r => r.integrity_check === 'ok');
}
const db = new Database(file, { strict: true });
let backupPath;
let inTxn = false;
try {
    db.exec('PRAGMA busy_timeout=5000');
    if (userObjects(db).length === 0) {
        console.log('Empty SQLite database; standard initialization will create schema.');
    }
    else {
        const trade = columns(db, 'Trade');
        const signal = columns(db, 'Signal');
        const receiptCols = ['market', 'accountMode', 'engineVersion', 'lifecycle', 'signalId', 'quoteAt', 'expiresAt', 'exitQuoteAt', 'resolvedAt', 'resolution'];
        const signalCols = ['market', 'accountMode', 'engineVersion', 'entryAt', 'expiresAt', 'candleAt', 'price'];
        const hasAll = receiptCols.every(n => trade.some(c => c.name === n)) && signalCols.every(n => signal.some(c => c.name === n));
        const checkpoint = userObjects(db).some(o => o.type === 'table' && o.name === 'DemoCheckpoint');
        const receiptIndex = db.query('PRAGMA index_list("Trade")').all()
            .some(i => i.name === 'Trade_signalId_key' && i.unique === 1);
        if (hasAll && checkpoint && receiptIndex) {
            console.log('Receipt schema already present; standard Prisma check will run.');
        }
        else {
            // Obtain SQLite write lock BEFORE reading the baseline and making the backup.
            db.exec('BEGIN IMMEDIATE');
            inTxn = true;
            const baseline = new Database(':memory:');
            try {
                baseline.exec(readFileSync(resolve(migrationDir, 'legacy-baseline.sql'), 'utf8'));
                if (shape(db) !== shape(baseline))
                    throw Error('Unknown or partial SQLite schema; no migration applied');
            }
            finally {
                baseline.close();
            }
            if (existsSync(file + '.receipts.json'))
                throw Error('Unexpected receipt journal in legacy database; no migration applied');
            if (!healthy(db))
                throw Error('Legacy SQLite integrity check failed');
            const before = counts(db);
            // The snapshot may contain private legacy credentials. Never share it.
            const candidate = file + '.legacy-backup-' + randomUUID() + '.db';
            // A separate readonly connection makes a standalone snapshot even in WAL
            // mode; the primary BEGIN IMMEDIATE prevents concurrent writers.
            closeSync(openSync(candidate, 'wx', 0o600));
            try {
                const reader = new Database(file, { readonly: true, strict: true });
                try {
                    reader.exec('PRAGMA busy_timeout=5000');
                    reader.query('VACUUM INTO ?').run(candidate);
                }
                finally { reader.close(); }
                const snapshot = new Database(candidate, { readonly: true, strict: true });
                try {
                    if (!healthy(snapshot) || shape(snapshot) !== shape(db) ||
                        JSON.stringify(counts(snapshot)) !== JSON.stringify(before))
                        throw Error('Backup verification failed; original database untouched');
                }
                finally { snapshot.close(); }
                const fd = openSync(candidate, 'r');
                try { fsyncSync(fd); }
                finally { closeSync(fd); }
            }
            catch (e) {
                try { unlinkSync(candidate); } catch { }
                throw e;
            }
            const dir = openSync(dirname(file), 'r');
            try {
                fsyncSync(dir);
            }
            finally {
                closeSync(dir);
            }
            backupPath = candidate;
            db.exec(readFileSync(resolve(migrationDir, 'migration.sql'), 'utf8'));
            if (!healthy(db) || JSON.stringify(counts(db)) !== JSON.stringify(before))
                throw Error('Migration preservation check failed');
            db.exec('COMMIT');
            inTxn = false;
            console.log('Known legacy schema upgraded additively; all four table counts retained; private backup saved.');
        }
    }
}
catch (e) {
    if (inTxn) {
        try {
            db.exec('ROLLBACK');
        }
        catch { }
    }
    // Keep verified backup if an additive migration itself failed; don't print DB contents.
    console.error(e instanceof Error ? e.message : 'Legacy schema check failed');
    if (backupPath)
        console.error('Private pre-migration backup retained adjacent to SQLite database.');
    process.exitCode = 1;
}
finally {
    db.close();
}
