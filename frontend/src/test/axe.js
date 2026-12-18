import axe from 'axe-core';

/**
 * Run axe on a rendered container and fail on serious or critical issues
 * (DESIGN_PLAN D7). Color contrast is off because jsdom does no layout or
 * cascade; contrast is covered by themeContrast.test.js and by Lighthouse.
 */
export async function expectNoSeriousA11yIssues(container = document.body) {
  const results = await axe.run(container, {
    rules: {
      'color-contrast': { enabled: false },
      // A single component rendered on its own has no page landmarks around it
      region: { enabled: false },
    },
    resultTypes: ['violations'],
  });
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const report = serious
    .map((v) => `${v.impact}: ${v.id} (${v.help})\n${v.nodes.slice(0, 3).map((n) => `  ${n.target.join(' ')}`).join('\n')}`)
    .join('\n');
  if (serious.length) throw new Error(`Accessibility issues:\n${report}`);
}
