import { expect, test } from 'bun:test';
import { prepareThemeDraft } from './theme-authoring-validation';
import { DEFAULT_THEME, normalizeTheme } from '../utils/theme-config';
import type { SpindleThemeState } from 'lumiverse-spindle-types';

const state: SpindleThemeState = {
  revision: '',
  theme: null,
  defaultTheme: DEFAULT_THEME,
  customCSS: { css: '', enabled: false, revision: 0, bundleId: null },
  components: {},
  backups: [],
};

test.each([
  '@import "https://example.com/theme.css"; body{color:red}',
  '@\\69mport "https://example.com/theme.css"; body{color:red}',
  'body{background:url(https://example.com/image.png)}',
  'body{background:url(\\68 ttps://example.com/image.png)}',
  'body{background:url(//example.com/image.png)}',
  'body{background:image-set("https://example.com/image.png" 1x)}',
  'body{--image:url(https://example.com/image.png)}',
])('backend CSS sanitization removes external resources: %s', (css) => {
  const prepared = prepareThemeDraft({ name: 'External resource', globalCSS: css }, state, 'merge');
  expect(prepared.globalCSS).not.toContain('example.com');
  expect(prepared.warnings).toContain(
    'External CSS imports or URLs were removed. Use bundled theme assets.',
  );
});

test('backend CSS validation preserves local resources and rejects incomplete syntax', () => {
  const css = 'body{background:url(./assets/image.png),url(data:image/png;base64,AAEC)}';
  expect(prepareThemeDraft({ name: 'Local resources', globalCSS: css }, state, 'merge').globalCSS).toBe(css);
  expect(() => prepareThemeDraft({ name: 'Incomplete', globalCSS: 'body{' }, state, 'merge')).toThrow(
    'INVALID_THEME_CSS:Unclosed CSS block or function',
  );
});

test('aggregate component payloads must fit settings storage before CSS parsing', () => {
  const components = Object.fromEntries(
    Array.from({ length: 128 }, (_, index) => [`Component${index}`, { css: '{'.repeat(20000) }]),
  );
  expect(() => prepareThemeDraft({ name: 'Oversized', components }, state, 'merge')).toThrow(
    'Setting "componentOverrides" exceeds',
  );
});

test('bounded component drafts still validate and preserve omitted components', () => {
  const current = {
    ...state,
    components: { Existing: { css: '.root{color:red}', tsx: '', enabled: false } },
  };
  const prepared = prepareThemeDraft(
    { name: 'Valid', components: { New: { css: '.root{color:blue}' } } },
    current,
    'merge',
  );
  expect(prepared.components.Existing).toEqual(current.components.Existing);
  expect(prepared.components.New).toEqual({ css: '.root{color:blue}', tsx: '', enabled: true });
});

const liquidTheme = {
  id: 'liquid',
  name: 'Liquid',
  mode: 'dark' as const,
  accent: { h: 263, s: 55, l: 65 },
  radiusScale: 1,
  enableGlass: true,
  fontScale: 1,
  liquidGlass: true,
};

test('accepts a complete liquid glass material on a theme', () => {
  const prepared = prepareThemeDraft(
    {
      name: 'Liquid',
      theme: {
        ...liquidTheme,
        liquidGlassControls: {
          edgeIntensity: 0.02,
          tintOpacity: 0.4,
          refraction: 1.5,
          cornerRadius: 0.3,
          saturation: 1.6,
          specularStrength: 1.2,
          rimStrength: 0.8,
          warp: true,
        },
      } as never,
    },
    state,
    'merge',
  );
  expect((prepared.theme as unknown as { liquidGlassControls?: unknown })?.liquidGlassControls).toEqual({
    edgeIntensity: 0.02,
    tintOpacity: 0.4,
    refraction: 1.5,
    cornerRadius: 0.3,
    saturation: 1.6,
    specularStrength: 1.2,
    rimStrength: 0.8,
    warp: true,
  });
});

test.each([
  ['unknown key', { nope: 1 }],
  ['out of range', { edgeIntensity: 4 }],
  ['wrong type', { tintOpacity: 'lots' }],
  ['non-boolean warp', { warp: 1 }],
  ['not an object', 42],
])('rejects an invalid liquid glass material (%s)', (_label, controls) => {
  expect(() =>
    prepareThemeDraft(
      { name: 'Liquid', theme: { ...liquidTheme, liquidGlassControls: controls } as never },
      state,
      'merge',
    ),
  ).toThrow('INVALID_THEME_DRAFT');
});

test('normalizeTheme clamps liquid glass values and drops unknown fields', () => {
  const normalized = normalizeTheme({
    ...liquidTheme,
    liquidGlassControls: { tintOpacity: 4, refraction: -1, cornerRadius: 0.3, extra: 1 },
  });
  expect((normalized as unknown as { liquidGlassControls?: unknown } | null)?.liquidGlassControls).toEqual({
    tintOpacity: 1,
    refraction: 0,
    cornerRadius: 0.3,
    warp: false,
  });
});

test('carries the floating chat toolbar toggle through validation and normalization', () => {
  const prepared = prepareThemeDraft(
    { name: 'Liquid', theme: { ...liquidTheme, floatingChatToolbar: false } as never },
    state,
    'merge',
  );
  expect((prepared.theme as unknown as { floatingChatToolbar?: unknown })?.floatingChatToolbar).toBe(
    false,
  );
  expect(() =>
    prepareThemeDraft(
      { name: 'Liquid', theme: { ...liquidTheme, floatingChatToolbar: 'off' } as never },
      state,
      'merge',
    ),
  ).toThrow('INVALID_THEME_DRAFT');
  const normalized = normalizeTheme({ ...liquidTheme, floatingChatToolbar: 'off' });
  expect(
    (normalized as unknown as { floatingChatToolbar?: unknown } | null)?.floatingChatToolbar,
  ).toBeUndefined();
});
