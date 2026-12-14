// Spray paint on a canvas: a picture shows up where a moving nozzle has sprayed — dots and a soft cloud
// around its path, denser where it passes again. The club's piece is sprayed this way when the app opens,
// a new NFT after a mint. The picture may come from another origin: the canvas is only drawn on, never read.

/** A point of the nozzle's path: x, y in shares of the canvas, the spray's spread in shares of its width. */
export type Stroke = [x: number, y: number, spread: number];

export interface SprayOptions {
    path: Stroke[];
    /** The path is sprayed at an even speed in this time. */
    ms: number;
    /** Then whatever is still bare comes in over this time. */
    settle?: number;
    /** Dots per pixel of the nozzle's way (at the canvas' own scale). */
    density?: number;
}

export interface Spraying {
    done: Promise<void>;
    /** Stops at once with the whole picture on. */
    finish(): void;
}

/** A soft round cloud (the spray's core), drawn once, stamped scaled. */
let cloud: HTMLCanvasElement | null = null;
function cloudSprite(): HTMLCanvasElement {
    if (cloud) return cloud;
    cloud = document.createElement('canvas');
    cloud.width = cloud.height = 64;
    const c = cloud.getContext('2d')!;
    const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(0,0,0,0.5)');
    g.addColorStop(0.45, 'rgba(0,0,0,0.22)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, 64, 64);
    return cloud;
}

/** Normal-ish random (sum of three uniforms), mean 0, about -1.5..1.5. */
const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;

export function spray(canvas: HTMLCanvasElement, picture: CanvasImageSource, o: SprayOptions): Spraying {
    const box = canvas.getBoundingClientRect();
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(1, Math.round(box.width * scale));
    const H = Math.max(1, Math.round(box.height * scale));
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d')!;
    const mask = document.createElement('canvas');
    mask.width = W;
    mask.height = H;
    const m = mask.getContext('2d')!;
    m.fillStyle = '#000';
    const sprite = cloudSprite();

    // the path at an even speed: lengths of its pieces in pixels
    const pts = o.path.map(([x, y, s]) => [x * W, y * H, s * W] as const);
    const lens = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]));
    const total = lens.reduce((a, b) => a + b, 0) || 1;
    const at = (d: number) => {
        let k = 0;
        while (k < lens.length - 1 && d > lens[k]) d -= lens[k++];
        const f = lens[k] ? Math.min(1, d / lens[k]) : 0;
        const a = pts[k];
        const b = pts[Math.min(k + 1, pts.length - 1)];
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f] as const;
    };
    const density = o.density ?? 0.9;
    const settle = o.settle ?? 260;

    const draw = (full: number) => {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.clearRect(0, 0, W, H);
        ctx.drawImage(picture, 0, 0, W, H);
        ctx.globalCompositeOperation = 'destination-in';
        ctx.drawImage(mask, 0, 0);
        if (full > 0) {
            ctx.globalCompositeOperation = 'source-over';
            ctx.globalAlpha = full;
            ctx.drawImage(picture, 0, 0, W, H);
            ctx.globalAlpha = 1;
        }
    };

    let walked = 0;
    let start = 0;
    let raf = 0;
    let resolve!: () => void;
    const done = new Promise<void>((r) => (resolve = r));
    const end = () => {
        cancelAnimationFrame(raf);
        draw(1);
        resolve();
    };
    const frame = (now: number) => {
        if (!start) start = now;
        const t = now - start;
        const to = Math.min(total, (t / o.ms) * total);
        // the nozzle's way since the last frame, a dab every few pixels
        const step = 3 * scale;
        for (let d = walked; d < to; d += step) {
            const [x, y, s] = at(d);
            const r = s * 0.5;
            m.globalAlpha = 0.55;
            m.drawImage(sprite, x - r * 1.6, y - r * 1.6, r * 3.2, r * 3.2);
            m.globalAlpha = 1;
            const n = Math.round(step * density * (s / (24 * scale)) * 6);
            for (let i = 0; i < n; i++) {
                const a = Math.random() * Math.PI * 2;
                const q = Math.abs(gauss()) * r * 1.5;
                const size = (0.7 + Math.random() ** 3 * 2.6) * scale;
                m.globalAlpha = 0.45 + Math.random() * 0.55;
                m.fillRect(x + Math.cos(a) * q, y + Math.sin(a) * q, size, size);
            }
        }
        walked = Math.max(walked, to);
        const rest = t - o.ms;
        if (rest >= settle) return end();
        draw(rest > 0 ? (rest / settle) ** 1.6 : 0);
        raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return { done, finish: end };
}

/** A zigzag over the whole canvas: `rows` passes top to bottom, each a little past the edges. */
export function zigzag(rows: number, spread: number, wobble = 0.03): Stroke[] {
    const path: Stroke[] = [];
    for (let i = 0; i < rows; i++) {
        const y = (i + 0.5) / rows;
        const [a, b] = i % 2 ? [1.06, -0.06] : [-0.06, 1.06];
        for (let k = 0; k <= 6; k++) {
            const x = a + ((b - a) * k) / 6;
            path.push([x, y + Math.sin(k * 1.3 + i) * wobble, spread]);
        }
    }
    return path;
}
