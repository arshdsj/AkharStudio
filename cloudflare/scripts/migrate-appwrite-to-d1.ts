import Database from 'better-sqlite3';
import fs from 'fs';
import { extractAppwriteSnapshot } from '../src/migration/appwriteSource';
import { verifySnapshotPayloads } from '../src/migration/payloadVerifier';
import { RemoteD1MigrationTarget } from '../src/migration/remoteD1Target';
import { runMigration } from '../src/migration/runner';
import { FileCheckpointStore, SqliteMigrationTarget } from '../src/migration/sqliteTarget';
import {
  AppwriteSnapshot,
  MigrationRunResult,
  MigrationTargetDb,
  SyntheticAccountPolicy,
  TargetEnvironment,
  TargetIdentity,
} from '../src/migration/types';

export type CliTargetMode = 'sqlite' | 'remote-d1';

export interface CliDependencies {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  sqliteDbFactory?: (sqlitePath: string) => Database.Database;
}

export function parseArgs(argv: string[]): Map<string, string | boolean> {
  const args = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      args.set(key, next);
      i++;
    } else {
      args.set(key, true);
    }
  }
  return args;
}

const KNOWN_PROD_ACCOUNT_ID = 'f021a0e81f79e4f73e70f9f338b5d52d';
const KNOWN_PROD_DB_ID = 'd5ea4c08-85b8-42a9-b37a-0b76beef9e07';

export function isProtectedProductionTarget(input: string | TargetIdentity): boolean {
  const fields =
    typeof input === 'string'
      ? [input]
      : [
          input.targetName,
          input.environment,
          input.databaseId || '',
          input.accountId || '',
          input.wranglerEnv || '',
        ];
  const joined = fields.join(' ').trim().toLowerCase();
  if (!joined) return true; // Fail closed on empty/unknown identity
  return (
    joined.includes('akhar-prod-db') ||
    joined.includes('akhar-api ') ||
    joined.endsWith('akhar-api') ||
    joined.includes(KNOWN_PROD_DB_ID) ||
    joined.includes('api.arshdsj.in') ||
    joined.includes('production') ||
    joined.includes('prod')
  );
}

export function resolveCliTargetIdentity(args: Map<string, string | boolean>): TargetIdentity {
  const targetName = ((args.get('target-name') as string) || '').trim();
  const environment = ((args.get('target-env') as TargetEnvironment) || 'local').trim() as TargetEnvironment;
  const databaseId = (args.get('database-id') as string | undefined)?.trim();
  const accountId = (args.get('account-id') as string | undefined)?.trim();
  const wranglerEnv = (args.get('wrangler-env') as string | undefined)?.trim();

  if (!targetName) {
    throw new Error('Missing --target-name. Failing closed because target identity cannot be established.');
  }
  if (!['local', 'test', 'production'].includes(environment)) {
    throw new Error(`Invalid --target-env "${environment}". Must be local | test | production.`);
  }

  return { targetName, environment, databaseId, accountId, wranglerEnv };
}

export async function runCliMigration(
  argv: string[],
  deps: CliDependencies = {}
): Promise<MigrationRunResult> {
  const env = deps.env || process.env;
  const args = parseArgs(argv);

  if (args.has('api-token') || args.has('cloudflare-api-token') || args.has('appwrite-api-key')) {
    throw new Error('Refusing credentials on CLI arguments; use environment variables only.');
  }

  const targetMode = ((args.get('target-mode') as string) || 'sqlite').trim() as CliTargetMode;
  if (targetMode !== 'sqlite' && targetMode !== 'remote-d1') {
    throw new Error(`Invalid --target-mode "${targetMode}". Must be sqlite | remote-d1.`);
  }

  const execute = args.get('execute') === true;
  const confirm = args.get('confirm') === true;
  const allowProduction = args.get('allow-production') === true;
  const policy = (args.get('policy') as SyntheticAccountPolicy) || 'all';
  if (!['all', 'allowlist', 'exclude-synthetic'].includes(policy)) {
    throw new Error(`Invalid --policy "${policy}". Must be all | allowlist | exclude-synthetic.`);
  }

  const allowlistRaw = args.get('allowlist');
  const allowlistUserIds =
    typeof allowlistRaw === 'string'
      ? allowlistRaw.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;

  const identity = resolveCliTargetIdentity(args);
  const isProd = isProtectedProductionTarget(identity);

  if (isProd && execute) {
    const prodDbId = (args.get('prod-db-id') as string | undefined)?.trim();
    const prodAccId = (args.get('prod-account-id') as string | undefined)?.trim();
    if (!confirm || !allowProduction || prodDbId !== KNOWN_PROD_DB_ID || prodAccId !== KNOWN_PROD_ACCOUNT_ID) {
      throw new Error(
        `Refusing production target "${identity.targetName}" without --execute --confirm --allow-production --prod-db-id ${KNOWN_PROD_DB_ID} --prod-account-id ${KNOWN_PROD_ACCOUNT_ID}.`
      );
    }
  }

  let target: MigrationTargetDb;
  if (targetMode === 'remote-d1') {
    if (args.has('sqlite')) {
      throw new Error('Conflicting flags: --sqlite cannot be used with --target-mode remote-d1.');
    }
    if (identity.environment === 'local') {
      throw new Error('Remote D1 target cannot use --target-env local. Specify test or production.');
    }
    if (!identity.databaseId || !identity.accountId) {
      throw new Error('Remote D1 target requires both --database-id and --account-id.');
    }
    const cfToken = (env.CLOUDFLARE_API_TOKEN || '').trim();
    if (!cfToken) {
      throw new Error('Missing CLOUDFLARE_API_TOKEN environment variable for --target-mode remote-d1.');
    }
    const remoteTarget = new RemoteD1MigrationTarget({
      identity,
      accountId: identity.accountId,
      databaseId: identity.databaseId,
      apiToken: cfToken,
      fetchImpl: deps.fetchImpl,
    });
    if (execute) {
      await remoteTarget.verifyTargetIdentity();
    }
    target = remoteTarget;
  } else {
    const targetSqlitePath = (args.get('sqlite') as string) || ':memory:';
    const db = deps.sqliteDbFactory ? deps.sqliteDbFactory(targetSqlitePath) : new Database(targetSqlitePath);
    target = new SqliteMigrationTarget(db, identity, isProd);
  }

  const fixturePath = args.get('fixture') as string | undefined;
  let snapshot: AppwriteSnapshot;
  if (fixturePath) {
    snapshot = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as AppwriteSnapshot;
  } else {
    snapshot = await extractAppwriteSnapshot({
      endpoint: env.APPWRITE_ENDPOINT || '',
      projectId: env.APPWRITE_PROJECT_ID || '',
      databaseId: env.APPWRITE_DATABASE_ID || '',
      apiKey: env.APPWRITE_API_KEY || '',
      fetchImpl: deps.fetchImpl,
    });
  }

  const payloadVerification = verifySnapshotPayloads(snapshot.projects, snapshot.chunks);
  if (payloadVerification.failedRevisionsCount > 0) {
    throw new Error(
      `Payload integrity verification failed on ${payloadVerification.failedRevisionsCount} revision(s); aborting.`
    );
  }

  const checkpointPath = args.get('checkpoint') as string | undefined;
  const checkpointStore = checkpointPath ? new FileCheckpointStore(checkpointPath) : undefined;
  const batchSize = args.get('batch-size') ? Number(args.get('batch-size')) : 25;

  return runMigration(snapshot, target, {
    policy,
    allowlistUserIds,
    dryRun: !execute,
    confirmExecute: confirm,
    allowProductionTarget: allowProduction,
    expectedProdDatabaseId: KNOWN_PROD_DB_ID,
    expectedProdAccountId: KNOWN_PROD_ACCOUNT_ID,
    batchSize,
    checkpointStore,
  });
}

async function main() {
  const result = await runCliMigration(process.argv.slice(2));

  console.log(
    JSON.stringify(
      {
        dryRun: result.dryRun,
        aborted: result.aborted,
        interrupted: result.interrupted,
        resumedFromCheckpoint: result.resumedFromCheckpoint,
        snapshotHash: result.plan.snapshotHash,
        counts: result.plan.counts,
        userDecisions: result.plan.userDecisions.map((d) => ({
          userId: d.userId,
          included: d.included,
          reason: d.reason,
        })),
        skippedRecords: result.plan.skippedRecords,
        projectSummaries: result.plan.projectSummaries,
        issues: result.plan.issues,
        reconciliation: result.reconciliation,
      },
      null,
      2
    )
  );

  if (result.aborted) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[migrate-appwrite-to-d1] Error:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
