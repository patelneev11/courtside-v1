#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const isRecord = (value) => value && typeof value === 'object' && !Array.isArray(value);
const isAmount = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isQuantity = (value) => Number.isSafeInteger(value) && value >= 0;
class MissingAiUsageError extends Error {}
const nanosPerDollar = 1e9;
const add = (a, b) => {
  const amount = a + b;
  if (!isQuantity(amount)) throw new Error('Spend exceeds the supported numeric range.');
  return amount;
};
const isoDate = (date) => date.toISOString().slice(0, 10);
const isDate = (value) => typeof value === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && isoDate(new Date(value)) === value;
const amountFrom = (record, key, optional = false) => {
  const value = optional && record[key] === undefined ? 0 : record[key];
  if (!isAmount(value)) throw new Error(`Invalid amount for ${key}.`);
  return value;
};
const quantityFrom = (record, key, optional = false) => {
  const value = optional && record[key] === undefined ? 0 : record[key];
  if (!isQuantity(value)) throw new Error(`Invalid quantity for ${key}.`);
  return value;
};

export function aiUsageCost(record, rates) {
  const tokensIn = quantityFrom(record, 'inputTokens');
  const tokensOut = quantityFrom(record, 'outputTokens');
  const clips = quantityFrom(record, 'clips', !(rates.usdPerClip > 0));
  const clipUnit = amountFrom(rates, 'usdPerClip', clips === 0);
  const cost = (tokensIn / 1e6) * amountFrom(rates, 'usdPerMillionInputTokens') +
    (tokensOut / 1e6) * amountFrom(rates, 'usdPerMillionOutputTokens') + clips * clipUnit;
  if (!isAmount(cost)) throw new Error('Invalid AI usage cost.');
  return cost;
}

export function budgetStatus(actualUsd, ceilingUsd) {
  if (!isAmount(actualUsd) || !isAmount(ceilingUsd) || ceilingUsd === 0) throw new Error('Invalid spend or budget ceiling.');
  const ratio = actualUsd / ceilingUsd;
  return ratio + Number.EPSILON >= 1 ? 'breach' : ratio + Number.EPSILON >= 0.8 ? 'warning' : 'ok';
}

export function buildSpendReport(ledger) {
  if (!isRecord(ledger) || ledger.currency !== 'USD' || !isDate(ledger.weekStart) ||
      !isDate(ledger.coverageStart) || !isDate(ledger.coverageEnd)) throw new Error('Expected a dated USD spend ledger.');
  const start = new Date(ledger.weekStart);
  if (start.getUTCDay() !== 1) throw new Error('weekStart must be Monday UTC.');
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  const weekEnd = isoDate(end);
  const months = [...new Set([ledger.weekStart.slice(0, 7), weekEnd.slice(0, 7)])];
  if (ledger.coverageStart > `${months[0]}-01` || ledger.coverageEnd < weekEnd) {
    throw new Error('Ledger coverage must include the full week and the beginning of each applicable month.');
  }
  if (!Array.isArray(ledger.ai)) throw new MissingAiUsageError('Missing AI usage records.');
  if (!isRecord(ledger.budgets?.accounts) || !isRecord(ledger.budgets?.global) || !isRecord(ledger.aiRates) ||
      !Array.isArray(ledger.aws)) throw new Error('Missing budgets, rates, or AWS ledger records.');

  const names = Object.keys(ledger.budgets.accounts).sort();
  if (!names.length || names.some((name) => !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(name))) {
    throw new Error('Provide at least one valid account alias.');
  }
  const zero = () => ({ awsNanos: 0, aiNanos: 0 });
  const blank = () => ({ weekly: zero(), monthly: Object.fromEntries(months.map((month) => [month, zero()])) });
  const totals = new Map(names.map((name) => [name, blank()]));
  const global = blank();

  const recordSpend = (record, kind, cost) => {
    const account = totals.get(record.account);
    if (!account || !isDate(record.date) || record.date < ledger.coverageStart || record.date > ledger.coverageEnd) {
      throw new Error('Ledger record has an unknown account or invalid date.');
    }
    if (record.date > weekEnd) return;
    const month = record.date.slice(0, 7);
    const nanos = Math.round(cost * nanosPerDollar);
    for (const totalsByPeriod of [account, global]) {
      if (months.includes(month)) totalsByPeriod.monthly[month][kind] = add(totalsByPeriod.monthly[month][kind], nanos);
      if (record.date >= ledger.weekStart) totalsByPeriod.weekly[kind] = add(totalsByPeriod.weekly[kind], nanos);
    }
  };

  for (const record of ledger.aws) {
    if (!isRecord(record)) throw new Error('Invalid AWS record.');
    recordSpend(record, 'awsNanos', amountFrom(record, 'costUsd'));
  }
  const aiCoverage = new Set();
  for (const record of ledger.ai) {
    if (!isRecord(record) || typeof record.model !== 'string' || !Object.hasOwn(ledger.aiRates, record.model) ||
        !isRecord(ledger.aiRates[record.model])) throw new Error('Invalid AI record or missing model price.');
    recordSpend(record, 'aiNanos', aiUsageCost(record, ledger.aiRates[record.model]));
    if (record.date >= ledger.weekStart && record.date <= weekEnd) {
      aiCoverage.add(`${record.account}:${record.date.slice(0, 7)}`);
    }
  }
  for (const name of names) {
    for (const month of months) {
      if (!aiCoverage.has(`${name}:${month}`)) throw new MissingAiUsageError('Missing AI usage for a budgeted account in the reported week.');
    }
  }

  const assess = (usage, ceilingUsd) => {
    const totalUsd = add(usage.awsNanos, usage.aiNanos) / nanosPerDollar;
    return {
      awsUsd: usage.awsNanos / nanosPerDollar, aiUsd: usage.aiNanos / nanosPerDollar,
      totalUsd, ceilingUsd, status: budgetStatus(totalUsd, ceilingUsd)
    };
  };
  const summarize = (data, budget) => {
    if (!isRecord(budget)) throw new Error('Invalid account budget.');
    return {
      weekly: assess(data.weekly, budget.weeklyUsd),
      monthly: Object.fromEntries(months.map((month) => [month, assess(data.monthly[month], budget.monthlyUsd)]))
    };
  };
  return {
    currency: 'USD', weekStart: ledger.weekStart, weekEnd,
    accounts: Object.fromEntries(names.map((name) => [name, summarize(totals.get(name), ledger.budgets.accounts[name])])),
    global: summarize(global, ledger.budgets.global)
  };
}

export function renderMarkdown(report) {
  const usd = (amount) => `$${amount.toFixed(2)}`;
  const rows = (label, data) => [
    ['Week', data.weekly], ...Object.entries(data.monthly).map(([month, budget]) => [`${month} MTD`, budget])
  ].map(([period, usage]) => `| ${label} | ${period} | ${usd(usage.awsUsd)} | ${usd(usage.aiUsd)} | ${usd(usage.totalUsd)} | ${usd(usage.ceilingUsd)} | ${usage.status.toUpperCase()} |`);
  return [
    `# Weekly FinOps: ${report.weekStart} to ${report.weekEnd} (UTC)`, '',
    '| Scope | Period | AWS | AI | Total | Ceiling | Status |',
    '| --- | --- | ---: | ---: | ---: | ---: | --- |',
    ...Object.entries(report.accounts).flatMap(([name, data]) => rows(name, data)), ...rows('All accounts', report.global)
  ].join('\n');
}

function main() {
  try {
    const { values } = parseArgs({ options: {
      input: { type: 'string' }, format: { type: 'string', default: 'both' }
    } });
    if (!values.input || !['both', 'json', 'markdown'].includes(values.format)) throw new Error();
    const report = buildSpendReport(JSON.parse(readFileSync(values.input, 'utf8')));
    if (values.format !== 'json') console.log(renderMarkdown(report));
    if (values.format === 'both') console.log('\n```json');
    if (values.format !== 'markdown') console.log(JSON.stringify(report, null, 2));
    if (values.format === 'both') console.log('```');
  } catch (error) {
    console.error(error instanceof MissingAiUsageError ? error.message
      : 'Invalid ledger or arguments. Use --input and optional --format both|json|markdown.');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
