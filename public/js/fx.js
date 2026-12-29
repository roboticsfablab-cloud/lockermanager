// Snow, number counters and pointer effects. Shared by the app and the login page.
var FX = (function() {
    var calm = window.matchMedia('(prefers-reduced-motion: reduce)');

    // ---------- Numbers count up to their value ----------
    function countUp(el, to) {
        to = Number(to) || 0;
        var from = Number(el.dataset.n) || 0;
        el.dataset.n = to;
        if (from === to || calm.matches || document.hidden) { el.textContent = to; return; }
        var start = performance.now();
        (function step(now) {
            if (Number(el.dataset.n) !== to) return; // a newer value took over
            var p = Math.min(1, Math.max(0, (now - start) / 600));
            el.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - p, 3)));
            if (p < 1) requestAnimationFrame(step);
        })(start);
    }

    // ---------- Light that follows the pointer across cards ----------
    var CARDS = '.home-card,.locker-card,.zone-card,.zone-area-card,.dept-card,.emp-card,.stat-card,.card';
    var hovered = null, queued = false, px = 0, py = 0;
    if (window.matchMedia('(hover: hover)').matches) {
        document.addEventListener('pointermove', function(e) {
            hovered = e.target.closest ? e.target.closest(CARDS) : null;
            px = e.clientX; py = e.clientY;
            if (!hovered || queued) return;
            queued = true;
            requestAnimationFrame(function() {
                queued = false;
                if (!hovered) return;
                var r = hovered.getBoundingClientRect();
                var x = (px - r.left) / r.width, y = (py - r.top) / r.height;
                hovered.style.setProperty('--mx', (x * 100).toFixed(1) + '%');
                hovered.style.setProperty('--my', (y * 100).toFixed(1) + '%');
                if (!calm.matches && hovered.classList.contains('home-card')) {
                    hovered.style.setProperty('--ry', ((x - 0.5) * 9).toFixed(2) + 'deg');
                    hovered.style.setProperty('--rx', ((0.5 - y) * 9).toFixed(2) + 'deg');
                }
            });
        }, { passive: true });
    }

    // ---------- Snow ----------
    // One canvas behind the page. Flakes drift with the pointer, burst on a
    // click, settle on the cards and the bottom edge, and fall off a card
    // when it is hovered.
    var LEDGES = '.page.active .home-card,.page.active .stat-card,.card';
    var STEP = 5, REACH = 120;
    var canvas, ctx, W, H, dpr, sprites, light;
    var flakes = [], ledges = [], ground = null;
    var raf = 0, last = 0, frame = 0, slow = 0, limit = Infinity, dirty = true;
    var wind = 0, gust = 0, mouse = { x: -999, y: -999 };

    function saved() { try { return localStorage.getItem('snow'); } catch (e) { return null; } }
    function isOn() { var s = saved(); return s ? s === 'on' : !calm.matches; }

    function sprite(kind) {
        var c = document.createElement('canvas'), g = c.getContext('2d');
        c.width = c.height = 48;
        var color = light ? '124,108,214' : '255,255,255';
        g.translate(24, 24);
        if (kind === 2) { // six-armed crystal
            g.strokeStyle = 'rgba(' + color + ',.95)'; g.lineWidth = 2.6; g.lineCap = 'round';
            for (var i = 0; i < 6; i++) {
                g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -20);
                g.moveTo(-5.5, -17); g.lineTo(0, -11.5); g.lineTo(5.5, -17); g.stroke();
                g.rotate(Math.PI / 3);
            }
        } else {
            var r = g.createRadialGradient(0, 0, 0, 0, 0, 22);
            r.addColorStop(0, 'rgba(' + color + ',1)');
            r.addColorStop(kind ? 0.55 : 0.2, 'rgba(' + color + ',' + (kind ? 0.9 : 0.5) + ')');
            r.addColorStop(1, 'rgba(' + color + ',0)');
            g.fillStyle = r; g.fillRect(-24, -24, 48, 48);
        }
        return c;
    }

    function newFlake(anywhere) {
        var depth = Math.random();
        var crystal = depth > 0.72 && Math.random() < 0.6;
        return {
            x: Math.random() * (W + 80) - 40, y: anywhere ? Math.random() * H : -20 - Math.random() * 60,
            vx: 0, vy: 0, depth: depth, fall: 22 + depth * 48,
            size: crystal ? 11 + depth * 8 : 3 + depth * 6,
            kind: crystal ? 2 : depth > 0.45 ? 1 : 0,
            alpha: (light ? 0.35 : 0.3) + depth * 0.5,
            sway: Math.random() * 6.3, turn: Math.random() * 6.3, spin: (Math.random() - 0.5) * 1.2, life: 0
        };
    }

    function resize() {
        W = innerWidth; H = innerHeight;
        dpr = Math.min(devicePixelRatio || 1, limit === Infinity ? 1.5 : 1);
        canvas.width = W * dpr; canvas.height = H * dpr;
        ground = { x: 0, y: H, w: W, r: 0, max: 26, h: new Float32Array(Math.ceil(W / STEP) + 1) };
        dirty = true;
    }

    function wanted() { return Math.min(limit, Math.max(36, Math.min(110, Math.round(W * H / 11500)))); }

    function measure() {
        dirty = false;
        var old = ledges;
        ledges = [];
        document.querySelectorAll(LEDGES).forEach(function(el) {
            var r = el.getBoundingClientRect();
            if (!r.width || r.bottom < 0 || r.top > H) return;
            var l = old.find(function(o) { return o.el === el; });
            var n = Math.ceil(r.width / STEP) + 1;
            if (!l || l.h.length !== n) l = { el: el, max: 11, h: new Float32Array(n), r: parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0 };
            l.x = r.left; l.y = r.top; l.w = r.width;
            ledges.push(l);
        });
    }

    // How far below its top edge a rounded corner starts, at distance d from the side.
    function corner(l, i) {
        var d = Math.min(i * STEP, l.w - i * STEP);
        if (d >= l.r) return 0;
        d = l.r - Math.max(0, d);
        return l.r - Math.sqrt(l.r * l.r - d * d);
    }

    function settle(l, f) {
        var i = Math.round((f.x - l.x) / STEP);
        if (i < 0 || i >= l.h.length) return false;
        var top = l.y + corner(l, i) - l.h[i];
        if (f.y < top || f.y > top + 16) return false;
        for (var k = -3; k <= 3; k++) {
            var j = i + k;
            if (j < 0 || j >= l.h.length) continue;
            var side = Math.min(j, l.h.length - 1 - j) * STEP;
            var edge = l === ground ? 1 : Math.max(0, Math.min(1, (side - l.r * 0.35) / (l.r + 1)));
            l.h[j] = Math.min(l.max * edge, l.h[j] + f.size * 0.16 * (1 - Math.abs(k) / 4));
        }
        return true;
    }

    function shake(el) {
        var l = ledges.find(function(o) { return o.el === el; });
        if (!l) return;
        for (var i = 0; i < l.h.length; i += 3) {
            if (l.h[i] > 1.5) burst(l.x + i * STEP, l.y - l.h[i], 1, 55);
        }
        l.h.fill(0);
    }

    function burst(x, y, n, power) {
        for (var i = 0; i < n && flakes.length < 240; i++) {
            var f = newFlake(true), a = Math.random() * 6.3, p = power * (0.4 + Math.random());
            f.x = x; f.y = y; f.vx = Math.cos(a) * p; f.vy = Math.sin(a) * p - power * 0.5;
            f.life = 1.6 + Math.random();
            flakes.push(f);
        }
    }

    function drawPile(l) {
        var n = l.h.length, any = false, i;
        for (i = 0; i < n; i++) if (l.h[i] > 0.4) { any = true; break; }
        if (!any) return;
        ctx.beginPath();
        ctx.moveTo(l.x, l.y + corner(l, 0));
        for (i = 0; i < n; i++) {
            // Smooth over neighbours so the pile looks soft.
            var h = (l.h[Math.max(0, i - 1)] + l.h[i] * 2 + l.h[Math.min(n - 1, i + 1)]) / 4;
            ctx.lineTo(Math.min(l.x + i * STEP, l.x + l.w), l.y + corner(l, i) - h);
        }
        for (i = n - 1; i >= 0; i--) ctx.lineTo(Math.min(l.x + i * STEP, l.x + l.w), l.y + corner(l, i) + (l.h[i] > 0.6 ? 1.5 : 0));
        ctx.closePath();
        ctx.fill();
    }

    function tick(now) {
        raf = requestAnimationFrame(tick);
        var dt = Math.min(0.05, (now - last) / 1000 || 0.016);
        var took = now - last;
        last = now; frame++;
        if (frame % 20 === 0) {
            if ((document.documentElement.dataset.theme === 'light') !== light) paint();
            canvas.hidden = !!document.querySelector('.modal-overlay.active');
        }
        if (canvas.hidden) return;
        if (dirty || frame % 45 === 0) measure();

        // On a slow device draw fewer flakes rather than slow the page down.
        slow += took > 24 && took < 200 ? 1 : slow > 0 ? -1 : 0;
        if (slow > 90 && limit > 28) { limit = Math.max(28, Math.round(wanted() / 2)); slow = 0; resize(); }

        gust *= Math.pow(0.35, dt);
        wind += ((Math.sin(now / 9000) * 9 + gust) - wind) * Math.min(1, dt * 2);

        var target = wanted(), steady = 0;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);

        ctx.globalAlpha = light ? 0.95 : 0.88;
        ctx.fillStyle = light ? '#ffffff' : '#ece9ff';
        if (light) { ctx.shadowColor = 'rgba(109,90,205,.4)'; ctx.shadowBlur = 4; }
        ledges.forEach(drawPile);
        drawPile(ground);
        ctx.shadowBlur = 0;

        for (var i = flakes.length - 1; i >= 0; i--) {
            var f = flakes[i];
            f.sway += dt * (0.6 + f.depth); f.turn += f.spin * dt;
            var dx = f.x - mouse.x, dy = f.y - mouse.y, d = dx * dx + dy * dy;
            if (d < REACH * REACH && d > 1) {
                d = Math.sqrt(d);
                var push = (1 - d / REACH) * 420 * dt;
                f.vx += dx / d * push; f.vy += dy / d * push;
            }
            var drag = Math.pow(0.12, dt);
            f.vx *= drag; f.vy *= drag;
            f.x += (f.vx + wind * (0.4 + f.depth) + Math.sin(f.sway) * 12) * dt;
            f.y += (f.vy + f.fall) * dt;

            var landed = false;
            if (f.vy > -20) {
                for (var k = 0; k < ledges.length && !landed; k++) landed = f.depth > 0.3 && settle(ledges[k], f);
                landed = landed || settle(ground, f);
            }
            if (f.life > 0) f.life -= dt;
            if (landed || f.y > H + 30 || f.life < 0) {
                if (f.life !== 0 || steady >= target) { flakes.splice(i, 1); continue; }
                flakes[i] = f = newFlake(false);
            }
            if (f.life === 0) steady++;
            if (f.x < -45) f.x = W + 40; else if (f.x > W + 45) f.x = -40;

            ctx.globalAlpha = f.alpha * (f.life > 0 ? Math.min(1, f.life) : 1);
            if (f.kind === 2) {
                ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.turn);
                ctx.drawImage(sprites[2], -f.size / 2, -f.size / 2, f.size, f.size);
                ctx.restore();
            } else ctx.drawImage(sprites[f.kind], f.x - f.size / 2, f.y - f.size / 2, f.size, f.size);
        }
        while (steady < target) { flakes.push(newFlake(frame < 3)); steady++; }
    }

    function paint() {
        light = document.documentElement.dataset.theme === 'light';
        sprites = [sprite(0), sprite(1), sprite(2)];
    }

    function run() {
        cancelAnimationFrame(raf);
        raf = 0;
        if (document.hidden || !isOn()) return;
        last = performance.now();
        raf = requestAnimationFrame(tick);
    }

    function start() {
        if (!isOn()) return;
        if (!canvas) {
            canvas = document.createElement('canvas');
            canvas.id = 'snow';
            canvas.setAttribute('aria-hidden', 'true');
            document.body.appendChild(canvas);
            ctx = canvas.getContext('2d');
            var lastX = null;
            addEventListener('resize', resize);
            addEventListener('scroll', function() { dirty = true; }, { passive: true });
            document.addEventListener('pagechange', function() { dirty = true; });
            document.addEventListener('visibilitychange', run);
            document.addEventListener('pointermove', function(e) {
                if (e.pointerType !== 'mouse') return;
                if (lastX !== null) gust = Math.max(-120, Math.min(120, gust + (e.clientX - lastX) * 0.35));
                lastX = mouse.x = e.clientX; mouse.y = e.clientY;
            }, { passive: true });
            document.documentElement.addEventListener('pointerleave', function() { mouse.x = mouse.y = -999; lastX = null; });
            document.addEventListener('pointerdown', function(e) {
                if (raf && !canvas.hidden) burst(e.clientX, e.clientY, 9, 130);
            }, { passive: true });
            document.addEventListener('pointerover', function(e) {
                var el = raf && e.target.closest && e.target.closest(LEDGES);
                if (el && !(e.relatedTarget && el.contains(e.relatedTarget))) shake(el);
            }, { passive: true });
        }
        paint(); resize();
        flakes = []; frame = 0; slow = 0;
        run();
    }

    function toggleSnow() {
        var on = !isOn();
        try { localStorage.setItem('snow', on ? 'on' : 'off'); } catch (e) { /* private mode: lasts for this page only */ }
        if (on) start();
        else { cancelAnimationFrame(raf); raf = 0; if (canvas) ctx.clearRect(0, 0, canvas.width, canvas.height); }
        showState();
    }
    function showState() {
        var b = document.getElementById('snowBtn');
        if (b) { b.classList.toggle('on', isOn()); b.setAttribute('aria-pressed', isOn()); }
    }

    showState();
    // After the first paint, so it never delays the page itself.
    if (document.readyState === 'complete') start(); else addEventListener('load', start);
    return { countUp: countUp, toggleSnow: toggleSnow, _snow: function() { return { flakes: flakes.length, on: !!raf, ledges: ledges, ground: ground }; } };
})();
