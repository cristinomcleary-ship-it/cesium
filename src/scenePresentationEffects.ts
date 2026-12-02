type EffectState = { enabled: boolean; reduced: boolean; running: boolean };
type Particle = { x: number; y: number; size: number; speed: number; phase: number };
const SVG_NS = 'http://www.w3.org/2000/svg';

/** Decorative UI only: bounded 2D drawing, independent of Cesium's render loop. */
export class ScenePresentationEffects {
  readonly canvas = document.createElement('canvas');
  readonly chassis = document.createElementNS(SVG_NS, 'svg');
  private readonly context: CanvasRenderingContext2D | null;
  private readonly motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly observer: ResizeObserver;
  private readonly particles: Particle[];
  private active = false;
  private enabled = true;
  private disposed = false;
  private frame: number | undefined;
  private lastTime = 0;
  private elapsed = 0;
  private frames = 0;
  private width = 0;
  private height = 0;
  private ratio = 1;

  constructor(private readonly root: HTMLElement, private readonly onState: (state: EffectState) => void) {
    this.canvas.className = 'sp-atmosphere';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.chassis.classList.add('sp-chassis');
    this.chassis.setAttribute('aria-hidden', 'true');
    this.chassis.setAttribute('focusable', 'false');
    for (const layer of [this.canvas, this.chassis]) {
      Object.assign(layer.style, {position:'absolute', inset:'0', width:'100%', height:'100%', pointerEvents:'none', zIndex:'-1'});
    }
    root.prepend(this.canvas, this.chassis);
    this.context = this.canvas.getContext('2d', {alpha:true});
    let seed = 1962;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    this.particles = Array.from({length:72}, () => ({x:random(), y:random(), size:.7 + random() * 1.3, speed:3 + random() * 7, phase:random() * Math.PI * 2}));
    this.observer = new ResizeObserver(() => { if (this.active && !document.hidden) this.resize(); });
    this.observer.observe(root);
    const center = root.querySelector('.sp-center');
    if (center) this.observer.observe(center);
    document.addEventListener('visibilitychange', this.sync);
    this.motion.addEventListener('change', this.sync);
    this.sync();
  }

  get diagnostics() {
    return {running:this.frame !== undefined, frames:this.frames, particleCount:this.width <= 760 ? 32 : 72, pixelRatio:this.ratio, width:this.width, height:this.height};
  }
  setActive(active: boolean): void {
    if (this.disposed) return;
    this.active = active;
    if (active) this.resize();
    this.sync();
  }
  setEnabled(enabled: boolean): void { if (!this.disposed) { this.enabled = enabled; this.sync(); } }

  private readonly sync = (): void => {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined; this.lastTime = 0;
    const running = !this.disposed && this.active && this.enabled && !document.hidden && !this.motion.matches && !!this.context;
    this.root.classList.toggle('is-motion-reduced', this.motion.matches);
    this.root.classList.toggle('is-motion-paused', !running);
    if (running) this.frame = requestAnimationFrame(this.tick);
    else if (this.active && !this.disposed && !document.hidden) this.draw();
    this.onState({enabled:this.enabled, reduced:this.motion.matches, running});
  };
  private readonly tick = (now: number): void => {
    if (this.disposed || !this.active || !this.enabled || document.hidden || this.motion.matches) { this.sync(); return; }
    if (!this.lastTime || now - this.lastTime >= 1000 / 24) {
      this.elapsed += this.lastTime ? Math.min(now - this.lastTime, 100) / 1000 : 0;
      this.lastTime = now;
      this.draw();
    }
    this.frame = requestAnimationFrame(this.tick);
  };

  private resize(): void {
    const bounds = this.root.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    this.width = bounds.width; this.height = bounds.height;
    this.ratio = Math.min(window.devicePixelRatio || 1, 1.25, Math.sqrt(2_600_000 / (this.width * this.height)), 4096 / this.width, 4096 / this.height);
    this.canvas.width = Math.max(1, Math.floor(this.width * this.ratio));
    this.canvas.height = Math.max(1, Math.floor(this.height * this.ratio));
    this.drawChassis(bounds);
    this.draw();
  }

  private draw(): void {
    const ctx = this.context, w = this.width, h = this.height;
    if (!ctx || !w || !h) return;
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const count = w <= 760 ? 32 : 72;
    const sceneHeight = w <= 760 ? Math.min(h - 32, 480) : h - 35;
    ctx.save(); ctx.beginPath(); ctx.rect(0, 90, w, Math.max(0, sceneHeight - 90)); ctx.clip();
    for (let index = 0; index < count; index++) {
      const p = this.particles[index];
      const x = p.x * w + Math.sin(this.elapsed * .12 + p.phase) * 9;
      const y = ((p.y * sceneHeight - this.elapsed * p.speed) % sceneHeight + sceneHeight) % sceneHeight;
      const alpha = .24 + (Math.sin(this.elapsed * .65 + p.phase) + 1) * .19;
      ctx.fillStyle = `rgba(86,203,255,${alpha})`;
      ctx.fillRect(x, y, p.size, p.size);
      if (index % 9 === 0) {
        ctx.fillStyle = `rgba(54,153,232,${alpha * .22})`;
        ctx.fillRect(x, y + 3, 1, 15 + p.size * 9);
        ctx.fillStyle = `rgba(76,194,255,${alpha * .13})`;
        ctx.fillRect(x - 3, y - 3, 7, 7);
      }
    }
    ctx.restore(); this.frames++;
  }

  private drawChassis(bounds: DOMRect): void {
    const w = this.width, h = this.height, mobile = w <= 760;
    const center = this.root.querySelector('.sp-center')?.getBoundingClientRect();
    const left = center ? center.left - bounds.left : w * .26;
    const right = center ? center.right - bounds.left : w * .74;
    const top = mobile ? 99 : 148, bottom = mobile ? Math.min(465, h - 40) : h - 83;
    const middle = top + (bottom - top) * .48;
    const edge = mobile ? 6 : 11;
    const outer = `M ${edge + 28} 6 H ${w * .31} L ${w * .31 + 18} 18 H ${w * .69 - 18} L ${w * .69} 6 H ${w - edge - 28} L ${w - edge} 34 V ${h - 64} L ${w - edge - 14} ${h - 50} V ${h - 32} H ${w * .72} L ${w * .72 - 12} ${h - 22} H ${w * .28 + 12} L ${w * .28} ${h - 32} H ${edge} V 34 Z`;
    const rail = (x: number, direction: number) => `M ${x + direction * 17} ${top} Q ${x - direction * 8} ${top + 54} ${x - direction * 12} ${middle - 22} L ${x} ${middle - 10} V ${middle + 44} L ${x - direction * 12} ${middle + 56} Q ${x - direction * 8} ${bottom - 47} ${x + direction * 17} ${bottom}`;
    const rails = mobile ? '' : `${rail(left - 11, 1)} ${rail(right + 11, -1)}`;
    const lower = `M ${left + 24} ${bottom + 18} H ${w * .42} L ${w * .42 + 14} ${bottom + 27} H ${w * .58 - 14} L ${w * .58} ${bottom + 18} H ${right - 24}`;
    this.chassis.setAttribute('viewBox', `0 0 ${w} ${h}`);
    this.chassis.setAttribute('preserveAspectRatio', 'none');
    // Geometry contains numbers generated here, never user-supplied markup.
    this.chassis.innerHTML = `<g fill="none" stroke-linejoin="round"><path d="${outer}" stroke="#18689c" stroke-width="1" opacity=".7"/><path d="${rails}" stroke="#086bb8" stroke-width="7" opacity=".12"/><path d="${rails}" stroke="#1479ba" stroke-width="3" opacity=".4"/><path d="${rails}" stroke="#51bfff" stroke-width="1" opacity=".86"/><path d="${lower}" stroke="#237aaf" stroke-width="2" opacity=".75"/></g>`;
    if (!mobile) {
      const floor = document.createElementNS(SVG_NS, 'path');
      let path = '';
      for (let i = 0; i < 9; i++) {
        const x = left + (right - left) * i / 8;
        path += `M ${w / 2 + (x - w / 2) * .36} ${h * .72} L ${x} ${h - 76} `;
      }
      for (const fraction of [.76,.82,.9]) path += `M ${left + 20} ${h * fraction} H ${right - 20} `;
      floor.setAttribute('d', path); floor.setAttribute('fill', 'none'); floor.setAttribute('stroke', '#237aa8'); floor.setAttribute('stroke-width', '.7'); floor.setAttribute('opacity', '.16');
      this.chassis.prepend(floor);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; this.active = false; this.sync();
    this.observer.disconnect();
    document.removeEventListener('visibilitychange', this.sync);
    this.motion.removeEventListener('change', this.sync);
    this.canvas.remove(); this.chassis.remove();
  }
}
