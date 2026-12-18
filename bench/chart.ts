// Renders the 2x2 evidence matrix (safe/breaking x replay clean/evidence found)
// as a zero dependency SVG built from fixtures/scenarios/*/expected.json.
// Output is deterministic: sorted names, fixed layout, all text escaped.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface Expected {
  scenario: string;
  breaking: boolean;
  expectReexecutions: number;
  expectDivergenceContains: string | null;
}

const ROOT = join(import.meta.dir, '..');
const SCENARIOS = join(ROOT, 'fixtures', 'scenarios');
const OUT = join(import.meta.dir, 'chart.svg');
const GREEN = '#1a7f37';
const RED = '#cf222e';
const WIDTH = 760;
const HEIGHT = 520;

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function loadExpected(): Expected[] {
  if (!existsSync(SCENARIOS)) throw new Error(`missing ${SCENARIOS}`);
  const expected: Expected[] = [];
  for (const name of readdirSync(SCENARIOS).sort()) {
    const path = join(SCENARIOS, name, 'expected.json');
    if (!existsSync(path)) continue;
    expected.push(JSON.parse(readFileSync(path, 'utf8')) as Expected);
  }
  if (expected.length !== 11) throw new Error(`expected 11 scenarios, found ${expected.length}`);
  return expected;
}

function main(): void {
  const all = loadExpected();
  const evidence = (item: Expected) =>
    item.expectDivergenceContains !== null || item.expectReexecutions > 0;
  const quadrants = [
    {
      title: 'safe / replay clean',
      color: GREEN,
      items: all.filter((s) => !s.breaking && !evidence(s)),
    },
    {
      title: 'safe / evidence found',
      color: RED,
      items: all.filter((s) => !s.breaking && evidence(s)),
    },
    {
      title: 'breaking / replay clean',
      color: GREEN,
      items: all.filter((s) => s.breaking && !evidence(s)),
    },
    {
      title: 'breaking / evidence found',
      color: RED,
      items: all.filter((s) => s.breaking && evidence(s)),
    },
  ];
  const cellW = 362;
  const cellH = 206;
  const gap = 8;
  const gridX = 14;
  const gridY = 72;
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" font-family="Helvetica, Arial, sans-serif">`,
  );
  parts.push(
    `<title>${escapeXml('langgraph-resume-guard evidence matrix: 11 scenarios by static verdict and replay evidence')}</title>`,
  );
  parts.push(`<rect width="${WIDTH}" height="${HEIGHT}" fill="#ffffff"/>`);
  parts.push(
    `<text x="${WIDTH / 2}" y="28" text-anchor="middle" font-size="17" font-weight="bold" fill="#111111">${escapeXml(
      'langgraph-resume-guard evidence matrix',
    )}</text>`,
  );
  parts.push(
    `<rect x="${gridX}" y="46" width="10" height="10" fill="${GREEN}"/><text x="${gridX + 16}" y="55" font-size="11" fill="#111111">${escapeXml(
      'replay clean (guard pass)',
    )}</text>`,
  );
  parts.push(
    `<rect x="${gridX + 150}" y="46" width="10" height="10" fill="${RED}"/><text x="${gridX + 166}" y="55" font-size="11" fill="#111111">${escapeXml(
      'evidence found',
    )}</text>`,
  );
  parts.push(
    `<text x="${WIDTH / 2}" y="55" text-anchor="middle" font-size="11" fill="#111111">${escapeXml(
      `${all.length} recorded scenarios`,
    )}</text>`,
  );
  quadrants.forEach((quadrant, index) => {
    const col = index % 2;
    const row = Math.floor(index / 2);
    const x = gridX + col * (cellW + gap);
    const y = gridY + row * (cellH + gap);
    parts.push(
      `<rect x="${x}" y="${y}" width="${cellW}" height="${cellH}" rx="6" fill="#ffffff" stroke="${quadrant.color}" stroke-width="1.5"/>`,
    );
    parts.push(
      `<text x="${x + 14}" y="${y + 24}" font-size="13" font-weight="bold" fill="${quadrant.color}">${escapeXml(
        quadrant.title,
      )}</text>`,
    );
    parts.push(
      `<text x="${x + 14}" y="${y + 44}" font-size="11" fill="#111111">${escapeXml(
        `${quadrant.items.length} scenario${quadrant.items.length === 1 ? '' : 's'}`,
      )}</text>`,
    );
    quadrant.items.forEach((item, line) => {
      parts.push(
        `<text x="${x + 14}" y="${y + 66 + line * 16}" font-size="11" fill="#333333">${escapeXml(item.scenario)}</text>`,
      );
    });
    if (quadrant.items.length === 0) {
      parts.push(
        `<text x="${x + 14}" y="${y + 66}" font-size="11" fill="#999999">${escapeXml('(none)')}</text>`,
      );
    }
  });
  parts.push(
    `<text x="${WIDTH / 2}" y="${HEIGHT - 12}" text-anchor="middle" font-size="10" fill="#666666">${escapeXml(
      'source: fixtures/scenarios/*/expected.json (deterministic output, regenerate with bun run chart)',
    )}</text>`,
  );
  parts.push('</svg>');
  writeFileSync(OUT, `${parts.join('\n')}\n`, 'utf8');
  console.log(`wrote ${OUT} (${quadrants.map((q) => q.items.length).join('/')})`);
}

main();
