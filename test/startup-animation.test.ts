import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  computeStartupFrameState,
  getStartupScene,
  STARTUP_REDUCED_DURATION_MS,
  STARTUP_TOTAL_DURATION_MS,
} from '../src/utils/startupTimeline.ts';

test('startup timeline covers the full 10-12s six-scene cinematic arc', () => {
  assert.ok(STARTUP_TOTAL_DURATION_MS >= 10_000 && STARTUP_TOTAL_DURATION_MS <= 12_000);
  assert.ok(STARTUP_REDUCED_DURATION_MS >= 1_500 && STARTUP_REDUCED_DURATION_MS <= 3_000);

  assert.equal(getStartupScene(0.0), 'awakening');
  assert.equal(getStartupScene(1.5), 'awakening');
  assert.equal(getStartupScene(3.5), 'activation');
  assert.equal(getStartupScene(6.5), 'formation');
  assert.equal(getStartupScene(8.5), 'collapse');
  assert.equal(getStartupScene(9.5), 'logo_reveal');
  assert.equal(getStartupScene(10.5), 'developer_credit');
  assert.equal(getStartupScene(11.8), 'developer_credit');
});

test('Scene 1-3 progress cleanly from core awakening to orbital particle formation', () => {
  const s0 = computeStartupFrameState(0);
  const s1 = computeStartupFrameState(1500);
  const s2 = computeStartupFrameState(3500);
  const s3 = computeStartupFrameState(6500);

  assert.equal(s0.scene, 'awakening');
  assert.equal(s0.coreIntensity, 0);
  assert.equal(s0.logoOpacity, 0);
  assert.equal(s0.creditOpacity, 0);

  assert.equal(s1.scene, 'awakening');
  assert.ok(s1.coreIntensity > 0.8);
  assert.ok(s1.beamSpread > 0.6);
  assert.ok(s1.sideRingsOpacity > 0.5);
  assert.equal(s1.particleActivation, 0);

  assert.equal(s2.scene, 'activation');
  assert.ok(s2.particleActivation > 0.4);
  assert.ok(s2.ringsOpacity > 0.7);

  assert.equal(s3.scene, 'formation');
  assert.equal(s3.particleActivation, 1);
  assert.equal(s3.orbitalMaturity, 1);
  assert.ok(s3.ringsOpacity > 0.9);
  assert.ok(s3.ringRadiusScale > 0.95);
  assert.equal(s3.logoOpacity, 0);
});

test('Scene 4 collapses energy into a horizontal white line before Scene 5 logo reveal', () => {
  const sCollapse = computeStartupFrameState(8750);
  assert.equal(sCollapse.scene, 'collapse');
  assert.ok(sCollapse.collapseProgress > 0.8);
  assert.ok(sCollapse.ringRadiusScale < 0.25);
  assert.ok(sCollapse.ringVerticalFlatten < 0.35);
  assert.ok(sCollapse.whiteLineOpacity > 0.5);
  assert.equal(sCollapse.logoOpacity, 0);
});

test('Scene 5 reveals original logo and Scene 6 fades in Developed by Rahat before seamless exit', () => {
  const sLogo = computeStartupFrameState(9600);
  assert.equal(sLogo.scene, 'logo_reveal');
  assert.ok(sLogo.logoOpacity > 0.75);
  assert.ok(sLogo.logoGlowIntensity > 0.5);
  assert.equal(sLogo.creditOpacity, 0);

  const sCredit = computeStartupFrameState(10800);
  assert.equal(sCredit.scene, 'developer_credit');
  assert.equal(sCredit.logoOpacity, 1);
  assert.equal(sCredit.creditOpacity, 1);
  assert.equal(sCredit.creditOffsetY, 0);
  assert.equal(sCredit.containerOpacity, 1);

  const sEnd = computeStartupFrameState(STARTUP_TOTAL_DURATION_MS);
  assert.equal(sEnd.containerOpacity, 0);
});

test('CinematicStartup preserves unaltered original BERU logo asset and exact developer credit', () => {
  const componentSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/components/CinematicStartup.tsx'),
    'utf8'
  );
  const logoPath = path.join(
    process.cwd(),
    'public/assets/aistudio/59cb3a7c86f67e5f29dba6d9f2ace624_12495e91.jpg'
  );

  assert.equal(fs.existsSync(logoPath), true, 'Original BERU AI logo asset must exist on disk');
  assert.ok(
    componentSrc.includes('/assets/aistudio/59cb3a7c86f67e5f29dba6d9f2ace624_12495e91.jpg'),
    'Must use the exact original BERU AI logo image without redrawing'
  );
  assert.ok(componentSrc.includes('Developed by Rahat'));
  assert.ok(componentSrc.includes('prefers-reduced-motion'));
  assert.ok(componentSrc.includes('cancelAnimationFrame'));
});

test('App renders CinematicStartup strictly once on initial boot via splashComplete gate', () => {
  const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.ok(appSrc.includes("import { CinematicStartup } from './components/CinematicStartup'"));
  assert.ok(appSrc.includes('<CinematicStartup onComplete={handleStartupComplete} />'));
  assert.equal(appSrc.includes('beru-splash-progress'), false);
});

test('App post-setup navigation routes directly to ChatScreen instead of SettingsScreen', () => {
  const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
  // FirstRunApiSetup onComplete must route to chat view
  assert.ok(
    appSrc.includes("setView('chat');\n          setActiveConversationId(null);"),
    'Must set view to chat upon FirstRunApiSetup completion'
  );
  assert.equal(
    appSrc.includes("<FirstRunApiSetup\n        providers={providers}\n        onComplete={async () => {\n          await loadBootstrap();\n          setView('settings');"),
    false,
    'Must not force navigation to settings on onboarding completion'
  );
});

test('UI Layering guarantees notification panel is stacked above dashboard logo and toggles visibility', () => {
  const notifSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/NotificationCenter.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
  const heroSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/GeminiShell.tsx'), 'utf8');

  // Notification center modal has top-tier z-index
  assert.ok(notifSrc.includes('z-[100]'), 'Notification panel must use z-[100] to sit above dashboard');
  assert.ok(notifSrc.includes('onOpenChange'), 'NotificationCenter must notify parent of expanded state');

  // App header has elevated z-index and passes notificationsOpen to ChatWorkspace
  assert.ok(appSrc.includes('relative z-40 flex h-12'), 'App header must have relative z-40 stacking context');
  assert.ok(appSrc.includes('onOpenChange={setNotificationsOpen}'), 'App must listen to notification open changes');
  assert.ok(appSrc.includes('notificationsOpen={notificationsOpen}'), 'App must pass notificationsOpen to ChatWorkspace');

  // HomeHero toggles visibility / opacity when notifications are open
  assert.ok(heroSrc.includes('notificationsOpen ?'), 'HomeHero must toggle styling when notifications are open');
  assert.ok(heroSrc.includes('invisible pointer-events-none opacity-0'), 'Dashboard logo must hide/fade when notifications are active');
});

test('Agent Reach ordered tool fallback cleanly pivots through handlers without throwing to user', async () => {
  const { executeWithOrderedFallback } = await import('../src/utils/agentReachFallback.ts');
  const result = await executeWithOrderedFallback(
    'youtube',
    'get_subtitles',
    [
      {
        toolName: 'broken_primary_tool',
        execute: async () => {
          throw new Error('429 Rate Limit Exceeded');
        },
      },
      {
        toolName: 'working_fallback_tool',
        execute: async (args) => {
          return { content: `Fallback subtitles for ${args.videoId}` };
        },
      },
    ],
    { videoId: 'dQw4w9WgXcQ' }
  );

  assert.equal(result.ok, true);
  assert.equal(result.usedTool, 'working_fallback_tool');
  assert.deepEqual(result.fallbackTrace, ['broken_primary_tool', 'working_fallback_tool']);
});

