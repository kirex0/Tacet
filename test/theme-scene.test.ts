/**
 * The scene engine: layout of layers, effects inside their areas, actors following worker states,
 * determinism, and safety at tiny sizes.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { parseTheme, type DisplayState } from "../src/theme/schema.js";
import { resolveTheme, type ResolvedScene, type ResolvedSprite } from "../src/theme/resolve.js";
import { createScene, gridText, runs, type Cell, type Grid, type Scene, type SceneWorker } from "../src/theme/scene.js";

const STEP = 125;
const sceneOf = (id: string): ResolvedScene => {
  const { theme, errors } = parseTheme(id, readFileSync(`themes/${id}.json`, "utf8"));
  assert.ok(theme, JSON.stringify(errors));
  const scene = resolveTheme(id, theme, { mode: "dark", caps: { depth: "truecolor", ascii: false } }).scene;
  assert.ok(scene, `${id} has no scene`);
  return scene;
};
const IDS = readdirSync("themes").map((f) => f.replace(/\.json$/, "")).filter((id) => {
  const { theme } = parseTheme(id, readFileSync(`themes/${id}.json`, "utf8"));
  return theme?.scene !== undefined;
});
const w = (id: string, state: DisplayState = "running", taskId = `T-${id}`): SceneWorker => ({ id, taskId, state });

/** Ticks in 125 ms steps, calling `seen` with the grid after each one. */
function each(scene: Scene, ms: number, workers: SceneWorker[], seen?: (grid: Grid, atMs: number) => void): void {
  for (let t = STEP; t <= ms; t += STEP) {
    scene.tick(STEP, workers);
    seen?.(scene.draw(), t);
  }
}
const run = (scene: Scene, ms: number, workers: SceneWorker[] = []): void => each(scene, ms, workers);
const lines = (grid: Grid) => gridText(grid).split("\n");
const shape = (grid: Grid, columns: number, rows: number) => {
  assert.equal(grid.length, rows);
  for (const row of grid) assert.equal(row.length, columns);
};
const spriteArts = (s: ResolvedSprite): string[] => [...s.frames.map((f) => f[0]!), ...(s.left ? spriteArts(s.left) : [])];
const arts = (scene: ResolvedScene) => (scene.actors?.sprites ?? []).flatMap(spriteArts);
const spriteIndex = (scene: ResolvedScene, grid: Grid): number => {
  const text = gridText(grid);
  return scene.actors!.sprites.findIndex((s) => spriteArts(s).some((art) => text.includes(art)));
};
/** Column and row of the first actor sprite in the grid. */
const find = (scene: ResolvedScene, grid: Grid): { x: number; y: number } | undefined => {
  const rowsText = lines(grid);
  for (const [y, line] of rowsText.entries()) for (const art of arts(scene)) if (line.includes(art)) return { x: line.indexOf(art), y };
  return undefined;
};
const visible = (scene: ResolvedScene, grid: Grid) => find(scene, grid) !== undefined;
const only = (scene: ResolvedScene, keep: Partial<ResolvedScene>): ResolvedScene => ({ layers: [], effects: [], visitors: [], ...keep } as ResolvedScene);

test("the grid is always exactly the asked size", () => {
  for (const id of IDS) {
    for (const [columns, rows] of [[80, 8], [80, 4], [200, 40]] as const) {
      const s = createScene(sceneOf(id), { columns, rows }, 3);
      shape(s.draw(), columns, rows);
      each(s, 10_000, [w("a"), w("b", "waiting")]);
      shape(s.draw(), columns, rows);
    }
  }
});

test("the same seed gives the same frames", () => {
  const frames = (seed: number) => {
    const s = createScene(sceneOf("aquarium"), { columns: 60, rows: 8 }, seed);
    const out: string[] = [];
    each(s, 40 * STEP, [w("a"), w("b")], (g) => out.push(gridText(g)));
    return out;
  };
  assert.deepEqual(frames(7), frames(7));
  assert.notDeepEqual(frames(7), frames(8));
});

test("layers are placed as declared", () => {
  const castle = "_|__|_|__|_";
  const tall = lines(createScene(sceneOf("aquarium"), { columns: 80, rows: 8 }, 1).draw());
  assert.equal(tall[7]!.slice(80 - 2 - castle.length, 80 - 2), castle);
  const short = gridText(createScene(sceneOf("aquarium"), { columns: 80, rows: 4 }, 1).draw());
  assert.ok(!short.includes(castle));

  const city = lines(createScene(sceneOf("rainy-city"), { columns: 80, rows: 4 }, 1).draw());
  const matches = (row: string, tile: string) => [...tile.repeat(Math.ceil(80 / tile.length)).slice(0, 80)].every((ch, i) => ch === " " || row[i] === ch);
  assert.ok(matches(city[3]!, "_ _ "), "the street is the last row");
  assert.ok(matches(city[2]!, "| . || . |_|. |__|  | .|__|.|"), "the skyline's bottom row is the row above");
});

test("a tiled layer covers the width", () => {
  const row = lines(createScene(sceneOf("rainy-city"), { columns: 80, rows: 4 }, 1).draw())[3]!;
  assert.equal(row, "_ _ ".repeat(20));
  const wide = lines(createScene(sceneOf("rainy-city"), { columns: 203, rows: 4 }, 1).draw())[3]!;
  assert.equal(wide, "_ _ ".repeat(51).slice(0, 203));
});

test("a scattered layer keeps its positions between ticks", () => {
  const s = createScene(sceneOf("forest"), { columns: 80, rows: 8 }, 5);
  const tops = (g: Grid) => [...lines(g)[3]!].flatMap((ch, i) => (ch === "^" ? [i] : []));
  const before = tops(s.draw());
  run(s, 3000);
  assert.deepEqual(tops(s.draw()), before);
  assert.ok(before.length >= 3);
  for (let i = 1; i < before.length; i++) assert.ok(before[i]! - before[i - 1]! >= 7 + 9, "a gap of at least the declared minimum");
});

test("an animated layer changes frame on its interval", () => {
  const s = createScene(sceneOf("campfire"), { columns: 80, rows: 8 }, 1);
  const fireTop = (g: Grid) => lines(g)[4]!.slice(36, 43);
  assert.equal(fireTop(s.draw())[3], "(");
  run(s, 250);
  const after = fireTop(s.draw());
  assert.equal(after[4], ")");
  assert.notEqual(after[3], "(");
});

test("a scrolling layer moves", () => {
  const scene = sceneOf("deep-space");
  const stars = scene.layers[0]!;
  const colour = stars.sprite.colors[0]![0];
  const width = stars.sprite.frames[0]![0]!.length;
  const row0 = (g: Grid) => g[0]!.map((c) => (c.color === colour ? c.ch : " ")).join("");
  const s = createScene(scene, { columns: 60, rows: 8 }, 1);
  const start = row0(s.draw());
  run(s, 5000);
  assert.notEqual(row0(s.draw()), start);
  const full = (Math.ceil(((width / 0.6) * 1000) / STEP) + 1) * STEP;
  run(s, full - 5000);
  assert.equal(row0(s.draw()), start);
});

test("waves scroll along their row", () => {
  const s = createScene(sceneOf("aquarium"), { columns: 80, rows: 8 }, 1);
  const pattern = new Set("~^~~^~~~^~~");
  const top = (g: Grid) => lines(g)[0]!;
  const start = top(s.draw());
  assert.ok([...start].every((ch) => pattern.has(ch)));
  run(s, 1000);
  const later = top(s.draw());
  assert.ok([...later].every((ch) => pattern.has(ch)));
  assert.notEqual(later, start);
});

test("effects stay inside span and area", () => {
  const camp = sceneOf("campfire");
  const rise = createScene(only(camp, { effects: camp.effects.filter((e) => e.type === "rise") }), { columns: 80, rows: 8 }, 2);
  const columnsSeen = new Set<number>();
  each(rise, 20_000, [], (g) => g.forEach((row) => row.forEach((c, x) => c.ch !== " " && columnsSeen.add(x))));
  assert.ok(columnsSeen.size > 0);
  for (const x of columnsSeen) assert.ok(x >= 0.46 * 80 && x < 0.54 * 80, `column ${x}`);

  const forest = sceneOf("forest");
  const stars = createScene(only(forest, { effects: forest.effects.filter((e) => e.type === "twinkle") }), { columns: 80, rows: 8 }, 2);
  const rowsSeen = new Set<number>();
  each(stars, 20_000, [], (g) => g.forEach((row, y) => row.forEach((c) => c.ch !== " " && rowsSeen.add(y))));
  assert.ok(rowsSeen.size > 0);
  for (const y of rowsSeen) assert.ok(y < 0.7 * 8, `row ${y}`);
});

test("a running worker gets one actor that moves", () => {
  const scene = sceneOf("aquarium");
  const s = createScene(scene, { columns: 80, rows: 8 }, 1);
  const workers = [w("a")];
  run(s, 2000, workers);
  const at2 = find(scene, s.draw());
  assert.ok(at2, "the sprite is drawn after 2 s");
  run(s, 2000, workers);
  const at4 = find(scene, s.draw());
  assert.ok(at4);
  assert.notEqual(at4.x, at2.x);
  const text = gridText(s.draw());
  assert.equal(arts(scene).reduce((n, art) => n + text.split(art).length - 1, 0), 1);
});

test("the same worker keeps the same sprite", () => {
  const scene = sceneOf("aquarium");
  const picked = [1, 2, 99].map((seed) => {
    const s = createScene(scene, { columns: 80, rows: 8 }, seed);
    run(s, 1000, [w("worker-x")]);
    return spriteIndex(scene, s.draw());
  });
  assert.notEqual(picked[0], -1);
  assert.deepEqual(picked, [picked[0], picked[0], picked[0]]);
});

test("an actor moving left uses its left art", () => {
  const scene = sceneOf("aquarium");
  const s = createScene(scene, { columns: 80, rows: 8 }, 4);
  const sprite = scene.actors!.sprites[0]!;
  const seen = { right: false, left: false };
  const all = scene.actors!.sprites;
  const tick = (g: Grid) => {
    const text = gridText(g);
    for (const sp of all) {
      if (text.includes(sp.frames[0]![0]!)) seen.right = true;
      if (sp.left && text.includes(sp.left.frames[0]![0]!)) seen.left = true;
    }
  };
  assert.ok(sprite);
  each(s, 30_000, [w("a")], tick);
  assert.deepEqual(seen, { right: true, left: true });
});

test("a waiting worker stops moving", () => {
  const scene = sceneOf("aquarium");
  const s = createScene(scene, { columns: 80, rows: 8 }, 1);
  run(s, 2000, [w("a")]);
  s.tick(STEP, [w("a", "waiting")]);
  const parked = find(scene, s.draw());
  assert.ok(parked);
  run(s, 3000, [w("a", "waiting")]);
  assert.deepEqual(find(scene, s.draw()), parked);
});

test("walkers stay on the bottom row; floaters stay in the upper half", () => {
  const city = sceneOf("rainy-city");
  const walk = createScene(city, { columns: 80, rows: 8 }, 1);
  let seen = 0;
  each(walk, 10_000, [w("a"), w("b")], (g) => {
    const at = find(city, g);
    if (at) {
      seen++;
      assert.equal(at.y, 7);
    }
  });
  assert.ok(seen > 0);

  const camp = sceneOf("campfire");
  const float = createScene(camp, { columns: 80, rows: 8 }, 1);
  seen = 0;
  each(float, 10_000, [w("a"), w("b"), w("c")], (g) => {
    for (const [y, line] of lines(g).entries()) {
      if (arts(camp).some((art) => line.includes(art))) {
        seen++;
        assert.ok(y < 4, `row ${y}`);
      }
    }
  });
  assert.ok(seen > 0);
});

test("a worker that becomes done leaves and is gone", () => {
  for (const id of IDS.filter((i) => sceneOf(i).actors)) {
    const scene = sceneOf(id);
    for (const state of ["done", "failed", "stopped"] as const) {
      const s = createScene(scene, { columns: 80, rows: 8 }, 1);
      run(s, 2000, [w("a", "running", "TASK-77")]);
      assert.ok(visible(scene, s.draw()), `${id} shows the actor`);
      run(s, 3000, [w("a", state, "TASK-77")]);
      const g = s.draw();
      assert.ok(!visible(scene, g), `${id} ${state}: sprite gone`);
      assert.ok(!gridText(g).includes("TASK-77"), `${id} ${state}: label gone`);
    }
  }
});

test("a worker that is already done when first seen never appears", () => {
  const scene = sceneOf("aquarium");
  for (const state of ["done", "failed", "stopped"] as const) {
    const s = createScene(scene, { columns: 80, rows: 8 }, 1);
    each(s, 5000, [w("a", state)], (g) => assert.ok(!visible(scene, g)));
  }
});

test("labels are drawn when there is room and never cut", () => {
  const scene = sceneOf("aquarium");
  const wide = createScene(scene, { columns: 80, rows: 8 }, 1);
  let shown = false;
  each(wide, 20_000, [w("a", "running", "T-12")], (g) => (shown ||= gridText(g).includes("T-12")));
  assert.ok(shown);
  for (const columns of [9, 11, 14]) {
    const s = createScene(scene, { columns, rows: 4 }, 1);
    each(s, 30_000, [w("a", "running", "T-12")], (g) => {
      const text = gridText(g);
      if (/T-|-12/.test(text)) assert.ok(text.includes("T-12"), `cut label at ${columns} columns`);
    });
  }
});

test("at most 12 actors are drawn", () => {
  const scene = sceneOf("aquarium");
  const s = createScene(scene, { columns: 200, rows: 40 }, 1);
  const workers = Array.from({ length: 20 }, (_, i) => w(`w${i}`));
  run(s, 2000, workers);
  const text = gridText(s.draw());
  const count = arts(scene).reduce((n, art) => n + text.split(art).length - 1, 0);
  assert.ok(count >= 9 && count <= 12, `${count} drawn`);
});

test("celebrate crosses once and finishes in under 2 s", () => {
  const scene = sceneOf("aquarium");
  const s = createScene(scene, { columns: 80, rows: 8 }, 1);
  const art = (g: Grid) => /<><|><>/.test(gridText(g));
  assert.ok(!art(s.draw()));
  s.tick(0, [], { celebrate: true });
  each(s, 500, []);
  assert.ok(art(s.draw()));
  each(s, 1500, []);
  assert.ok(!art(s.draw()));
});

test("a visitor appears within its interval", () => {
  const scene = sceneOf("rainy-city");
  const [truck] = scene.visitors;
  const s = createScene(scene, { columns: 80, rows: 8 }, 11);
  let seen = false;
  // Its first appearance is somewhere in [0, every[1]]; the extra minute is the time it takes to drive in.
  each(s, (truck!.every[1] + 60) * 1000, [], (g) => (seen ||= gridText(g).includes("'--'")));
  assert.ok(seen);
});

test("resize to tiny sizes is safe", () => {
  for (const id of IDS) {
    const s = createScene(sceneOf(id), { columns: 80, rows: 8 }, 1);
    const workers = [w("a"), w("b", "waiting")];
    for (const [columns, rows] of [[3, 1], [0, 0], [80, 8], [1, 5], [5, 1], [40, 3]] as const) {
      s.resize({ columns, rows });
      s.tick(STEP, workers, { celebrate: true });
      shape(s.draw(), columns, rows);
      each(s, 2000, workers, (g) => shape(g, columns, rows));
    }
  }
});

test("nothing is drawn outside the grid", () => {
  for (const id of IDS) {
    const s = createScene(sceneOf(id), { columns: 20, rows: 4 }, 9);
    const workers = Array.from({ length: 6 }, (_, i) => w(`w${i}`, i === 3 ? "waiting" : "running", `T-${i}`));
    each(s, 20_000, workers, (g) => shape(g, 20, 4));
  }
});

test("runs joins neighbours of one colour", () => {
  const cells: Cell[] = [{ ch: "a", color: "red" }, { ch: "b", color: "red" }, { ch: "c", color: "blue" }, { ch: " " }];
  assert.deepEqual(runs(cells), [{ text: "ab", color: "red" }, { text: "c", color: "blue" }, { text: " " }]);
});

test("a scattered layer never lands on a single-copy layer", () => {
  const overlap = (scene: ResolvedScene, scatterIndex: number, onceIndex: number, columns: number, rows: number, seed: number, at: string) => {
    const { layers } = scene;
    const once = layers[onceIndex]!.sprite;
    const fire = { w: Math.max(...once.frames[0]!.map((l) => [...l].length)), h: once.frames[0]!.length };
    const x0 = layers[onceIndex]!.align === "right" ? columns - fire.w - 2 : layers[onceIndex]!.align === "center" ? Math.floor((columns - fire.w) / 2) : 2;
    const colour = layers[scatterIndex]!.sprite.colors[0]!.find((c) => c !== undefined);
    const s = createScene(scene, { columns, rows }, seed);
    run(s, at === "later" ? 1000 : 0);
    const grid = s.draw();
    for (let y = rows - fire.h; y < rows; y++) for (let x = x0; x < x0 + fire.w; x++) assert.notEqual(grid[y]![x]!.color, colour, `${columns}x${rows} seed ${seed}: scatter at ${x},${y}`);
  };
  const camp = sceneOf("campfire");
  // Pines are green (success); nothing else in the fire's box uses that colour.
  const pine = camp.layers[0]!.sprite.colors[0]![3];
  assert.ok(pine);
  for (const columns of [60, 78, 100, 140]) for (let seed = 1; seed <= 10; seed++) overlap(camp, 0, 1, columns, 8, seed, "now");
  const sea = sceneOf("aquarium");
  for (let seed = 1; seed <= 10; seed++) overlap(sea, 0, 1, 80, 8, seed, "later");
});

test("walkers never overlap and every label avoids other sprites and labels", () => {
  const city = sceneOf("rainy-city");
  const s = createScene(city, { columns: 80, rows: 4 }, 3);
  const workers = [1, 2, 3, 4].map((i) => w(`w${i}`, "running", `T-${i}`));
  each(s, 30_000, workers, (g) => {
    const text = lines(g)[3]!;
    const boxes: Array<[number, number]> = [];
    for (const art of new Set(arts(city))) for (let at = text.indexOf(art); at >= 0; at = text.indexOf(art, at + 1)) boxes.push([at, at + art.length]);
    boxes.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < boxes.length; i++) assert.ok(boxes[i - 1]![1] <= boxes[i]![0], `overlap in ${text}`);
  });

  // The same scene without labels, and with only the actors left, shows which cells are sprites and which are labels.
  for (const id of IDS.filter((i) => sceneOf(i).actors)) {
    const base = sceneOf(id);
    const actorsOnly = (label: boolean): ResolvedScene => ({ ...base, layers: [], visitors: [], effects: base.effects.filter((e) => e.type === "waves"), actors: { ...base.actors!, label } });
    const six = Array.from({ length: 6 }, (_, i) => w(`k${i}`, "running", `T-${i}`));
    const [withLabels, without] = [true, false].map((label) => createScene(actorsOnly(label), { columns: 40, rows: 6 }, 5));
    for (let t = STEP; t <= 20_000; t += STEP) {
      withLabels!.tick(STEP, six);
      without!.tick(STEP, six);
      const [a, b] = [withLabels!.draw(), without!.draw()];
      let changed = 0;
      a.forEach((row, y) => row.forEach((c, x) => c.ch !== b[y]![x]!.ch && (b[y]![x]!.ch === " " ? changed++ : assert.fail(`${id}: a label covers a sprite at ${x},${y}`))));
      const whole = six.filter((k) => gridText(a).includes(k.taskId)).length;
      assert.equal(changed, whole * 3, `${id}: labels overlap or are cut`);
    }
  }
});

test("actors and labels keep off the rows waves draw on", () => {
  const scene = sceneOf("aquarium");
  const pattern = new Set("~^~~^~~~^~~");
  for (const rows of [8, 4]) {
    const s = createScene(scene, { columns: 80, rows }, 3);
    const five = Array.from({ length: 5 }, (_, i) => w(`s${i}`, "running", `T-${i}`));
    each(s, 30_000, five, (g) => assert.ok([...lines(g)[0]!].every((ch) => pattern.has(ch)), `row 0 at ${rows} rows: ${lines(g)[0]}`));
  }
});
