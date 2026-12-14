import { main } from './main.mjs';

try {
  process.exitCode = await main();
} catch (error) {
  process.stdout.write(JSON.stringify({ ok: false, error: { code: error.code ?? 'IO', message: error.message, ...(error.details === undefined ? {} : { details: error.details }) } }, null, 2) + '\n');
  process.exitCode = 2;
}
