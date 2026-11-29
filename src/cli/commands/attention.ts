import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { ATTENTION_RULES, buildAttention, type AttentionItem } from '../../services/attention.js';

function printItems(items: AttentionItem[], detailed: boolean): void {
  if (items.length === 0) {
    console.log('No attention items from available data.');
    return;
  }
  for (const item of items.slice(0, detailed ? 200 : 40)) {
    console.log(`[${item.priority.toUpperCase()}] ${item.kind.replace(/-/g, ' ')} — ${item.title}`);
    console.log(`    ${item.detail}`);
    console.log(`    Freshness: ${item.freshnessLabel} | Source: ${item.repository || item.projectName || 'system'}`);
    if (detailed) console.log(`    Rule: ${item.evidence}`);
  }
}

export function registerAttentionCommand(program: Command): void {
  program
    .command('attention')
    .description('Show a prioritized, evidence-based attention center.')
    .option('--prs', 'Only PR-derived signals.')
    .option('--projects', 'Only project-derived signals.')
    .option('--detailed', 'Show the documented rule for each signal.')
    .option('--rules', 'Print the attention priority rules.')
    .action(async (options: { prs?: boolean; projects?: boolean; detailed?: boolean; rules?: boolean }) => {
      await withServices(async (context) => {
        if (options.rules) {
          console.log('ATTENTION RULES');
          for (const rule of ATTENTION_RULES) console.log(`  ${rule.kind.padEnd(20)} ${rule.priority.padEnd(16)} ${rule.rule}`);
          return;
        }
        const report = buildAttention(context, { now: context.now });
        let items = report.items;
        if (options.prs) items = items.filter((item) => item.prNumber !== null);
        if (options.projects) items = items.filter((item) => item.projectName !== null || item.kind === 'database-warning' || item.kind.endsWith('failure'));
        console.log(`ATTENTION CENTER — showing ${items.length} of ${report.items.length} items: critical ${items.filter((i) => i.priority === 'critical').length}, needs attention ${items.filter((i) => i.priority === 'needs-attention').length}, informational ${items.filter((i) => i.priority === 'informational').length}`);
        printItems(items, Boolean(options.detailed));
        for (const note of report.notes) console.log('NOTE: ' + note);
      });
    });
}
