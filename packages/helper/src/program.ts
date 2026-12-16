import { Command } from 'commander';
import { broker, helperRun, hookPreToolUse, join } from './commands';
import { genCommand } from './gen/command';
import { keyCommand } from './key-command';
import { realExec } from './os/exec';
import { helperServiceControl, helperServiceStatus } from './up/service-control';
import { doctor, down, selfUpdate, status, up } from './up/up';
import { VERSION } from './version';

export function buildProgram(): Command {
  const program = new Command();
  program
    .name('junto')
    .description('Junto CLI and helper: bring your own AI to a shared table.')
    .version(VERSION, '-v, --version')
    .option('--verbose', 'print every external command');
  const exec = () => realExec(program.opts<{ verbose?: boolean }>().verbose === true);

  program
    .command('up')
    .description('Host a room server on this machine (Docker + Tailscale). Safe to rerun.')
    .option('--source <dir>', 'build the images from a local checkout (while the repo is private)')
    .action(async (o: { source?: string }) => {
      process.exitCode = await up(exec(), { source: o.source, join: (url) => join(url, {}) });
    });
  program
    .command('down')
    .description('Stop the room server (containers and volumes are kept).')
    .action(async () => {
      process.exitCode = await down();
    });
  program
    .command('status')
    .description('Containers, tailnet nodes, helper service, versions.')
    .action(async () => {
      process.exitCode = await status(exec());
    });
  program
    .command('doctor')
    .description('Check everything and say how to fix what is wrong.')
    .action(async () => {
      process.exitCode = await doctor(exec());
    });
  program
    .command('update')
    .description("Replace this junto with the room server's version and restart the helper.")
    .action(async () => {
      process.exitCode = await selfUpdate(exec());
    });

  program
    .command('join')
    .description(
      'Connect this laptop to a room server: Claude Code check, SSH alias, background helper.',
    )
    .argument('<server-url>', 'e.g. https://junto-john.tail1234.ts.net')
    .option('--claude <path>', 'path to the claude binary (default: found via your shell)')
    .option('--skip-ssh', "don't write or test the SSH alias")
    .option('--no-service', "don't install the background helper service")
    .option('--dev-as <login>', 'development only: act as a dev identity on a `pnpm dev` server')
    .action(
      async (
        url: string,
        o: { claude?: string; skipSsh?: boolean; service: boolean; devAs?: string },
      ) => {
        process.exitCode = await join(url, {
          claude: o.claude,
          skipSsh: o.skipSsh,
          noService: !o.service,
          devAs: o.devAs,
        });
      },
    );

  const helper = program.command('helper').description('The background helper that runs your AI.');
  helper
    .command('run')
    .description('Run the helper in the foreground (the service runs this).')
    .action(async () => {
      process.exitCode = await helperRun();
    });
  for (const action of ['start', 'stop'] as const) {
    helper
      .command(action)
      .description(`${action} the helper service`)
      .action(async () => {
        process.exitCode = (await helperServiceControl(exec(), action)) ? 0 : 1;
      });
  }
  helper
    .command('status')
    .description('Is the helper service running?')
    .action(async () => {
      process.stdout.write(`${await helperServiceStatus(exec())}\n`);
    });

  // ADR 0028: what your AI runs for network git and deploys (you can run them too, during its turn).
  const git = program
    .command('git')
    .description("Network git for your AI's table, as you (ADR 0028).");
  for (const op of ['fetch', 'pull'] as const) {
    git
      .command(op)
      .description(`${op} the table's repo`)
      .action(async () => {
        process.exitCode = await broker({ op });
      });
  }
  git
    .command('push [branch]')
    .description("push a branch (the table's default branch needs your approval in the chat)")
    .action(async (branch?: string) => {
      process.exitCode = await broker({ op: 'push', ...(branch ? { branch } : {}) });
    });
  git
    .command('pr <branch> <title> [body]')
    .description("open a pull request from a pushed branch into the table's default branch")
    .allowUnknownOption() // a Markdown body may start with "- "
    .action(async (branch: string, title: string, body?: string) => {
      process.exitCode = await broker({ op: 'pr', branch, title, body: body ?? '' });
    });
  git
    .command('pr-edit <number> [title] [body]')
    .description("change a pull request's title and description (number alone: show them)")
    .allowUnknownOption()
    .action(async (number: string, title?: string, body?: string) => {
      process.exitCode = await broker({
        op: 'pr-edit',
        number: Number(number),
        ...(title !== undefined ? { title } : {}),
        ...(body !== undefined ? { body } : {}),
      });
    });
  program
    .command('deploy')
    .description("ask to redeploy the table's app (you approve in the chat)")
    .action(async () => {
      process.exitCode = await broker('deploy');
    });

  // ADR 0050: API keys for your AIs, kept on this laptop.
  const key = program
    .command('key')
    .description('API keys for your AIs (kept on this laptop only).');
  key
    .command('set <name>')
    .description('save a key: anthropic, openai, google, openrouter or deepseek')
    .action(async (name: string) => {
      process.exitCode = await keyCommand('set', name);
    });
  key
    .command('rm <name>')
    .description('remove a saved key')
    .action(async (name: string) => {
      process.exitCode = await keyCommand('rm', name);
    });
  key
    .command('list')
    .description('which keys are saved (masked)')
    .action(async () => {
      process.exitCode = await keyCommand('list');
    });

  program
    .command('gen', { hidden: true })
    .description('a generator AI turn (used internally, ADR 0050)')
    .command('openrouter')
    .requiredOption('--kind <kind>')
    .requiredOption('--model <model>')
    .requiredOption('--out <dir>')
    .action(async (o: { kind: string; model: string; out: string }) => {
      process.exitCode = await genCommand(o);
    });

  const hook = program.command('hook').description('Claude Code hooks (used internally).');
  hook
    .command('pretooluse')
    .requiredOption('--alias <alias>', 'the room server SSH alias')
    .option(
      '--format <format>',
      'claude (default), gemini (ADR 0045) or hermes (ADR 0050)',
      'claude',
    )
    .action(async (o: { alias: string; format: string }) => {
      process.exitCode = await hookPreToolUse(
        o.alias,
        o.format === 'gemini' || o.format === 'hermes' ? o.format : 'claude',
      );
    });
  return program;
}
