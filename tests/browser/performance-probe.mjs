// Manual, observer-free LAN performance probe. The observer is used in separate setup tabs only.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { newProgress, SAVE_KEY } from '../../src/save.mjs';
import { launchBrowser, openPage, poll } from './cdp.mjs';

const origin = new URL(process.env.GTC_PERF_ORIGIN ?? 'http://192.168.1.138:8080/');
assert.equal(origin.search, '', 'Timing origin must be the ordinary game URL');
const repeats = Number(process.env.GTC_PERF_REPEATS ?? 3);
assert.ok(Number.isInteger(repeats) && repeats >= 1 && repeats <= 6);
const size = { width: 390, height: 600, mobile: true };
const deviceScaleFactor = Number(process.env.GTC_PERF_DPR ?? 2.5);
const cpu = Number(process.env.GTC_PERF_CPU ?? 4);
assert.ok(deviceScaleFactor >= 2 && deviceScaleFactor <= 3);
assert.ok(Number.isFinite(cpu) && cpu >= 1 && cpu <= 20);
const diagnose = process.env.GTC_PERF_PROFILE === '1';
const homeOnly = process.env.GTC_PERF_HOME_ONLY === '1';
// Diagnostic thresholds, not product SLAs. A two-refresh interval exceeds 25 ms.
const budget = { play: 250, latePct: 10 };
const scenarios = [{ id: 'C1-01', index: 0 }, { id: 'C1-14', index: 13 }];
const browser = await launchBrowser();
const evidence = await mkdtemp(join(tmpdir(), 'gtc-perf-baseline-'));
const data = { browser: browser.version, size, deviceScaleFactor, cpu, budget, results: [] };
const frameMS = 1000 / 60;
const round = value => Math.round(value * 100) / 100;
const screen = () => ({ ...size, deviceScaleFactor, screenWidth: size.width, screenHeight: size.height });
const metricNames = ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'JSHeapUsedSize', 'Nodes'];

async function phase(page, expected) {
  return poll(() => page.read(expected => window.__getawayScene?.()?.phase === expected, expected), expected, 10000);
}

async function installProgress(page, scenario) {
  if (!scenario.index) return;
  await page.read((key, progress) => localStorage.setItem(key, JSON.stringify(progress)), SAVE_KEY, {
    ...newProgress('city-hatchback'),
    cleared: Array.from({ length: scenario.index }, (_, index) => `C1-${String(index + 1).padStart(2, '0')}`),
  });
}

async function tap(page, point) {
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...point, id: 1 }] });
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function setup(scenario) {
  const url = new URL(origin);
  url.searchParams.set('observe', '1');
  const page = await openPage(browser.connection, url.href, size);
  try {
    await page.send('Emulation.setDeviceMetricsOverride', screen());
    await phase(page, 'home');
    await installProgress(page, scenario);
    if (scenario.index) {
      const time = await page.read(() => performance.timeOrigin);
      await page.send('Page.reload', { ignoreCache: true });
      await poll(() => page.read(time => performance.timeOrigin !== time, time), 'setup reload');
      await phase(page, 'home');
    }
    const mission = await page.center(`mission:${scenario.id}`);
    await tap(page, mission);
    await phase(page, 'briefing');
    const play = await page.center('card:start');
    const briefing = (await page.pixels()).toString('base64');
    await tap(page, play);
    await phase(page, 'driving');
    const brake = await page.center('drive:brake');
    const driving = (await page.pixels()).toString('base64');
    return { mission, play, brake, briefing, driving };
  } finally {
    await page.close();
  }
}

function compareFrames(decoder, refs, pictures) {
  return decoder.read(async (refs, pictures) => {
    const canvas = new OffscreenCanvas(195, 300);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    async function sample(source) {
      const bytes = Uint8Array.from(atob(source), value => value.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes]));
      ctx.drawImage(bitmap, 0, 0, 195, 300);
      bitmap.close();
      const hud = ctx.getImageData(0, 0, 195, 51).data;
      const controls = ctx.getImageData(0, 265, 195, 34).data;
      return [hud, controls];
    }
    function difference(a, b) {
      let total = 0;
      let count = 0;
      for (let part = 0; part < a.length; part += 1) {
        for (let i = 0; i < a[part].length; i += 16) {
          for (let c = 0; c < 3; c += 1) total += Math.abs(a[part][i + c] - b[part][i + c]);
          count += 3;
        }
      }
      return total / count;
    }
    const briefing = await sample(refs.briefing);
    const driving = await sample(refs.driving);
    const results = [];
    for (const picture of pictures) {
      const pixels = await sample(picture);
      results.push({ briefing: difference(pixels, briefing), driving: difference(pixels, driving) });
    }
    return results;
  }, { briefing: refs.briefing, driving: refs.driving }, pictures);
}

function isDriving(score) {
  return score.driving < 20 && score.driving < score.briefing * .68;
}

async function metrics(page) {
  const response = await page.send('Performance.getMetrics');
  return Object.fromEntries(response.metrics.filter(({ name }) => metricNames.includes(name)).map(({ name, value }) => [name, value]));
}

function delta(start, end) {
  return Object.fromEntries(Object.entries(end).map(([name, value]) =>
    [name.endsWith('Duration') ? `${name}Ms` : name, round((value - start[name]) * (name.endsWith('Duration') ? 1000 : 1))]));
}

async function measureHome(repeat) {
  const page = await openPage(browser.connection, 'about:blank', size);
  try {
    await page.send('Emulation.setDeviceMetricsOverride', screen());
    await page.send('Emulation.setCPUThrottlingRate', { rate: cpu });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.addEventListener('focusin', event => {
        if (event.target instanceof HTMLCanvasElement) window.perfHomeReady = performance.now();
      }, { once: true });
    ` });
    await page.send('Page.navigate', { url: origin.href });
    const homeMs = await poll(() => page.read(() => window.perfHomeReady), 'initial Home canvas focus', 10000);
    assert.equal(await page.read(() => typeof window.__getawayScene), 'undefined');
    assert.deepEqual(page.errors, []);
    return { repeat, homeMs: round(homeMs) };
  } finally {
    await page.close();
  }
}

async function recordWarm(page, target) {
  await page.read(() => {
    const sample = { stamps: [], longTasks: [], active: true };
    const observer = new PerformanceObserver(list => {
      for (const task of list.getEntries()) sample.longTasks.push({ time: task.startTime, duration: task.duration });
    });
    observer.observe({ type: 'longtask' });
    function frame(time) {
      if (!sample.active) return;
      sample.stamps.push(time);
      requestAnimationFrame(frame);
    }
    window.perfWarm = sample;
    window.finishPerfWarm = () => { sample.active = false; observer.disconnect(); return sample; };
    requestAnimationFrame(frame);
  });
  const start = await metrics(page);
  await delay(950);
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...target, id: 1 }] });
  await delay(160);
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await delay(2950);
  const end = await metrics(page);
  const sample = await page.read(() => window.finishPerfWarm());
  const intervals = sample.stamps.slice(1).map((stamp, index) => stamp - sample.stamps[index]).sort((a, b) => a - b);
  const percentile = p => round(intervals[Math.ceil(p * intervals.length) - 1]);
  const slots = intervals.reduce((sum, interval) => sum + Math.max(1, Math.round(interval / frameMS)), 0);
  assert.ok(sample.stamps.at(-1) - sample.stamps[0] >= 3000, 'The recorder must span the warm driving window');
  return {
    ...sample, durationMs: round(sample.stamps.at(-1) - sample.stamps[0]),
    p50: percentile(.5), p95: percentile(.95), p99: percentile(.99),
    latePct: round(100 * intervals.filter(interval => interval > 25).length / intervals.length),
    missedSlotsPct: round(100 * (slots - intervals.length) / slots),
    cpu: delta(start, end),
  };
}

async function takeProfile(page, refs) {
  // Keep sampled stacks and compositor tracing out of the timing repeats.
  const events = [];
  let complete;
  const finished = new Promise(resolve => { complete = resolve; });
  const unsubscribe = browser.connection.subscribe(({ method, params }) => {
    if (method === 'Tracing.dataCollected') events.push(...params.value);
    if (method === 'Tracing.tracingComplete') complete();
  });
  try {
    await page.send('Profiler.enable');
    await page.send('Profiler.setSamplingInterval', { interval: 1200 });
    await browser.connection.send('Tracing.start', {
      categories: 'devtools.timeline,cc,disabled-by-default-devtools.timeline.frame',
      transferMode: 'ReportEvents',
    });
    await page.send('Profiler.start');
    let warm;
    let profile;
    try {
      warm = await recordWarm(page, refs.brake);
    } finally {
      ({ profile } = await page.send('Profiler.stop'));
      await browser.connection.send('Tracing.end');
      await finished;
    }
    await writeFile(join(evidence, 'pursuit.cpuprofile'), JSON.stringify(profile));
    await writeFile(join(evidence, 'pursuit.trace.json'), JSON.stringify({ traceEvents: events }));
    return warm;
  } finally {
    unsubscribe();
  }
}

async function measure(scenario, refs, decoder, repeat, profile = false) {
  const page = await openPage(browser.connection, 'about:blank', size);
  const pictures = [];
  let stopCollecting;
  try {
    await page.send('Emulation.setDeviceMetricsOverride', screen());
    await page.send('Emulation.setCPUThrottlingRate', { rate: cpu });
    await page.send('Page.navigate', { url: origin.href });
    await poll(() => page.read(() => document.readyState === 'complete' && Boolean(document.querySelector('canvas'))), 'live canvas');
    await installProgress(page, scenario);
    if (scenario.index) {
      const time = await page.read(() => performance.timeOrigin);
      await page.send('Page.reload', { ignoreCache: true });
      await poll(() => page.read(time => performance.timeOrigin !== time, time), 'timing reload');
    }
    await poll(() => page.read(() => document.activeElement instanceof HTMLCanvasElement), 'ready Home canvas', 10000);
    await tap(page, refs.mission);
    await poll(async () => {
      const [score] = await compareFrames(decoder, refs, [(await page.pixels()).toString('base64')]);
      return score.briefing < 10 && score.briefing < score.driving * .6;
    }, 'real painted briefing', 10000);
    assert.equal(await page.read(() => typeof window.__getawayScene), 'undefined');
    assert.equal(await page.read(() => window.devicePixelRatio), deviceScaleFactor);
    await page.send('Emulation.setCPUThrottlingRate', { rate: cpu });
    await page.send('Performance.enable');
    const backing = await page.read(() => {
      const canvas = document.querySelector('canvas');
      return { width: canvas.width, height: canvas.height };
    });
    await page.read(() => {
      window.addEventListener('pointerup', event => {
        if (event.target instanceof HTMLCanvasElement) window.perfPlayEpoch = performance.timeOrigin + performance.now();
      }, { capture: true, once: true });
    });
    stopCollecting = browser.connection.subscribe(event => {
      if (event.method !== 'Page.screencastFrame') return;
      pictures.push({ data: event.params.data, timestamp: event.params.metadata.timestamp });
      void page.send('Page.screencastFrameAck', { sessionId: event.params.sessionId }).catch(() => {});
    });
    await page.send('Page.startScreencast', { format: 'jpeg', quality: 75, maxWidth: 195, maxHeight: 300, everyNthFrame: 1 });
    await poll(() => pictures.length > 0, 'the last painted postcard');
    const start = await metrics(page);
    await tap(page, refs.play);
    await delay(650);
    await page.send('Page.stopScreencast');
    stopCollecting();
    stopCollecting = undefined;
    const play = await page.read(() => window.perfPlayEpoch);
    assert.ok(Number.isFinite(play));
    const startupCpu = delta(start, await metrics(page));
    await delay(350);
    const warm = profile ? await takeProfile(page, refs) : await recordWarm(page, refs.brake);
    const last = (await page.pixels()).toString('base64');
    const scores = await compareFrames(decoder, refs, [...pictures.map(frame => frame.data), last]);
    assert.ok(isDriving(scores.pop()), 'Warm window ends on the actual driving HUD');
    const first = scores.findIndex((score, index) => pictures[index].timestamp * 1000 >= play && isDriving(score));
    assert.ok(first >= 0, `No painted driving frame matched: ${JSON.stringify(scores)}`);
    const playMs = round(pictures[first].timestamp * 1000 - play);
    await writeFile(join(evidence, `${scenario.id}-${repeat}-first-drive.jpg`), Buffer.from(pictures[first].data, 'base64'));
    assert.deepEqual(page.errors, []);
    return { mission: scenario.id, repeat, playMs, firstFrameScore: scores[first], startupCpu, backing, warm };
  } finally {
    stopCollecting?.();
    await page.close();
  }
}

try {
  const system = await browser.connection.send('SystemInfo.getInfo');
  data.glRenderer = system.gpu.auxAttributes?.glRenderer;
  if (homeOnly) {
    for (let repeat = 1; repeat <= repeats; repeat += 1) data.results.push(await measureHome(repeat));
    await writeFile(join(evidence, 'home.json'), JSON.stringify(data, null, 2));
    console.log(`Cold navigation to canvas focus at ${cpu}×: ${data.results.map(result => result.homeMs).join(', ')}ms`);
    console.log(`Raw Home results: ${evidence}`);
  } else {
    const decoder = await openPage(browser.connection, 'about:blank');
    try {
      for (const scenario of scenarios) {
        const refs = await setup(scenario);
        for (let repeat = 1; repeat <= repeats; repeat += 1) {
          const sample = await measure(scenario, refs, decoder, repeat);
          data.results.push(sample);
          await writeFile(join(evidence, 'baseline.json'), JSON.stringify(data, null, 2));
          const { warm } = sample;
          console.log(`${sample.mission} #${repeat} Play ${sample.playMs}ms, warm p95/p99 ${warm.p95}/${warm.p99}ms, ` +
            `late ${warm.latePct}%, missed slots ${warm.missedSlotsPct}%, ` +
            `${warm.cpu.ScriptDurationMs}ms script, ${warm.cpu.TaskDurationMs}ms main task, ${warm.longTasks.length} long tasks`);
        }
        if (diagnose && scenario.index) {
          data.profileRun = await measure(scenario, refs, decoder, 'profile', true);
          await writeFile(join(evidence, 'baseline.json'), JSON.stringify(data, null, 2));
          console.log(`Separate pursuit CPU profile and compositor trace saved (${data.profileRun.warm.stamps.length} samples).`);
        }
      }
      console.log(`Raw results and first painted frames: ${evidence}`);
      const red = data.results.some(result => result.playMs > budget.play || result.warm.latePct > budget.latePct);
      console.log(red ? 'RED: diagnostic start or frame budget exceeded.' : 'GREEN: within diagnostic start and frame budgets.');
      if (red) process.exitCode = 1;
    } finally {
      await decoder.close();
    }
  }
} finally {
  await browser.close();
}
