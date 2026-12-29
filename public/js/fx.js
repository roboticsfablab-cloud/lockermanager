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
    // Flakes drift with the pointer and settle on cards, menu rows and the bottom
    // edge. The pointer sweeps the piles aside, a click knocks a card clean, and
    // dragging on the empty home page rolls a snowball that flies when released.
    // Two canvases: one behind the page, one in front of it for what lies on the
    // home page and the sidebar, whose backgrounds would hide the first.
    // [selector, tallest pile, share of the flakes it catches, in front?]
    var LEDGES = [
        ['.page.active .home-card', 26, 1, true],
        ['.page.active .home-search', 13, 0.5, true],
        ['.sidebar-search-box', 9, 0.3, true],
        ['.sidebar-link', 6, 0.28, true],
        ['.sidebar-footer-btn', 8, 1, true],
        ['.page.active .stat-card,.page.active .locker-card,.page.active .zone-card,.page.active .dept-card,.page.active .emp-card', 15, 0.55, false],
        ['.card', 18, 1, false]
    ];
    var ANY_LEDGE = LEDGES.map(function(l) { return l[0]; }).join(',');
    var STEP = 5, REACH = 120, BRUSH = 22, MAX_FLAKES = 320;
    var canvas, ctx, back, front, topCanvas, W, H, dpr, sprites, light;
    var flakes = [], ledges = [], ground = null, piles = new WeakMap(), sidebar = null, clipTop = 0;
    var raf = 0, last = 0, frame = 0, slow = 0, limit = Infinity, dirty = true, moved = 0;
    var wind = 0, gust = 0, mouse = { x: -999, y: -999 }, trail = [], ball = null;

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

    // Without the scroll bar, or everything lands a few pixels off.
    function viewWidth() { return document.documentElement.clientWidth; }

    function resize() {
        var lying = ground && ground.h;
        W = viewWidth(); H = innerHeight;
        dpr = Math.min(devicePixelRatio || 1, limit === Infinity ? 1.5 : 1);
        [canvas, topCanvas].forEach(function(c) { c.width = W * dpr; c.height = H * dpr; });
        ground = { x: 0, y: H, w: W, r: 0, max: 26, share: 1, wake: 0, h: new Float32Array(Math.ceil(W / STEP) + 1) };
        if (lying) ground.h.set(lying.subarray(0, ground.h.length));
        dirty = true;
    }

    function wanted() { return Math.min(limit, Math.max(36, Math.min(110, Math.round(W * H / 11500)))); }

    function place(l) {
        var r = l.el.getBoundingClientRect();
        l.x = r.left; l.y = r.top; l.w = r.width; l.bottom = r.bottom;
        return r;
    }

    function measure() {
        if (viewWidth() !== W) resize(); // a scroll bar came or went
        dirty = false;
        ledges = [];
        var bar = document.querySelector('.topbar'), side = document.getElementById('sidebar');
        clipTop = bar ? bar.getBoundingClientRect().bottom : 0;
        side = side && W > 1024 ? side.getBoundingClientRect() : null;
        sidebar = side && side.right > 0 && side.left < W ? side : null;
        var nav = sidebar && document.querySelector('.sidebar-nav').getBoundingClientRect();
        var searching = document.querySelector('.sidebar-search-results.open');
        LEDGES.forEach(function(kind) {
            document.querySelectorAll(kind[0]).forEach(function(el) {
                var inSide = !!el.closest('.sidebar');
                if (inSide && (!sidebar || searching)) return;
                var l = piles.get(el) || { el: el, wake: 0 }, r = place(l), n = Math.ceil(r.width / STEP) + 1;
                if (!r.width || r.bottom < 0 || r.top > H || r.right < 0 || r.left > W) return;
                if (el.classList.contains('sidebar-link') && (r.top < nav.top - 2 || r.top > nav.bottom)) return;
                if (!l.h || l.h.length !== n) {
                    l.h = new Float32Array(n);
                    l.r = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
                }
                l.max = kind[1]; l.share = kind[2]; l.front = kind[3]; l.side = inSide;
                piles.set(el, l); // a pile waits for its page to be opened again
                ledges.push(l);
            });
        });
    }

    // How far below its top edge a rounded corner starts, at distance d from the side.
    function corner(l, i) {
        var d = Math.min(i * STEP, l.w - i * STEP);
        if (d >= l.r) return 0;
        d = l.r - Math.max(0, d);
        return l.r - Math.sqrt(l.r * l.r - d * d);
    }

    // The most snow that can lie at column j: it thins out towards the corners.
    function room(l, j) {
        if (l === ground) return l.max;
        var side = Math.min(j, l.h.length - 1 - j) * STEP;
        return l.max * Math.max(0, Math.min(1, (side - l.r * 0.35) / (Math.min(l.r, 14) + 1)));
    }

    // Adds snow around a column; reach is in columns. Returns what found no room.
    function heap(l, i, amount, reach) {
        for (var k = -reach; k <= reach; k++) {
            var j = i + k;
            if (j >= 0 && j < l.h.length) l.h[j] = Math.min(Math.max(l.h[j], room(l, j)), l.h[j] + amount * (1 - Math.abs(k) / (reach + 1)));
        }
        l.wake = 40;
    }

    function settle(l, f) {
        var i = Math.round((f.x - l.x) / STEP);
        if (i < 0 || i >= l.h.length || f.pass === l) return false;
        var top = l.y + corner(l, i) - l.h[i];
        if (f.y < top || f.y > top + 16) return false;
        // Some fall past, so what is lower down gets its share too.
        if (Math.random() > l.share) { if (!f.heavy) f.pass = l; return false; }
        heap(l, i, f.size * 0.3, 3);
        return true;
    }

    // Steep sides slide until the pile looks natural.
    function relax(l) {
        l.wake--;
        for (var i = 1; i < l.h.length; i++) {
            var d = l.h[i] - l.h[i - 1];
            if (Math.abs(d) < 2.4) continue;
            var move = (d - Math.sign(d) * 2.4) * 0.3;
            l.h[i] -= move; l.h[i - 1] += move;
        }
    }

    function shake(el) {
        var l = ledges.find(function(o) { return o.el === el; });
        if (!l) return;
        for (var i = 0; i < l.h.length; i += 3) {
            if (l.h[i] > 1.5) chunk(l.x + i * STEP, l.y - l.h[i], (Math.random() - 0.5) * 160, -60 - Math.random() * 120, l);
        }
        l.h.fill(0);
    }

    // The pointer going through a pile: half of what it touches is pushed along,
    // the rest is thrown up in its direction.
    function sweep(x0, y0, x1, y1, dt) {
        var dist = Math.hypot(x1 - x0, y1 - y0), steps = Math.min(60, Math.ceil(dist / 8));
        var vx = Math.max(-900, Math.min(900, (x1 - x0) / dt)), cleared = 0;
        var dir = Math.abs(x1 - x0) > 1 ? Math.sign(x1 - x0) : 0;
        for (var s = 1; s <= steps; s++) {
            var x = x0 + (x1 - x0) * s / steps, y = y0 + (y1 - y0) * s / steps;
            ledges.concat(ground).forEach(function(l) {
                if (x < l.x - BRUSH || x > l.x + l.w + BRUSH || y < l.y - l.max - 14 || y > l.y + l.r + 16) return;
                var mid = Math.round((x - l.x) / STEP), reach = Math.ceil(BRUSH / STEP), taken = 0;
                for (var i = Math.max(0, mid - reach); i <= Math.min(l.h.length - 1, mid + reach); i++) {
                    var base = l.y + corner(l, i);
                    if (l.h[i] < 0.3 || y < base - l.h[i] - 10 || y > base + 16) continue;
                    var take = l.h[i] * Math.min(1, 1.3 * (1 - Math.abs(i - mid) / (reach + 1)));
                    l.h[i] -= take; taken += take;
                }
                if (taken < 0.5) return;
                cleared += taken; l.wake = 40;
                var ahead = mid + dir * (reach + 2);
                if (dir && ahead > 0 && ahead < l.h.length) { heap(l, ahead, taken / 14, 4); taken *= 0.65; }
                var bits = taken / 9;
                for (bits = Math.floor(bits) + (Math.random() < bits % 1 ? 1 : 0); bits > 0; bits--) {
                    chunk(x + (Math.random() - 0.5) * BRUSH, l.y - 6, vx * (0.15 + Math.random() * 0.3) + (Math.random() - 0.5) * 90, -90 - Math.random() * 150, l);
                }
            });
        }
        return cleared;
    }

    // A clump that flies, falls quickly and settles where it lands: anywhere but
    // on the ledge it was swept from, which would never get clean.
    function chunk(x, y, vx, vy, from) {
        if (flakes.length >= MAX_FLAKES) return;
        var f = newFlake(true);
        f.x = x; f.y = y; f.vx = vx; f.vy = vy; f.heavy = true;
        f.kind = 1; f.size = 5 + Math.random() * 6; f.alpha = 0.95; f.depth = 0.6; f.life = 4; f.pass = from;
        flakes.push(f);
    }

    // ---- Snowball ----
    function rollBall(x, y) { ball = { x: x, y: y, r: 6, vx: 0, vy: 0, held: true, age: 0 }; }
    function throwBall() {
        if (!ball || !ball.held) return;
        ball.held = false;
        if (ball.age < 0.18) ball = null; // a plain click
    }
    function splat(l) {
        heap(l, Math.round((ball.x - l.x) / STEP), ball.r * 0.9, Math.round(ball.r / 2.4));
        for (var i = 0; i < ball.r; i++) chunk(ball.x, ball.y - 4, ball.vx * 0.2 + (Math.random() - 0.5) * 260, -80 - Math.random() * 200);
        ball = null;
    }
    function moveBall(dt) {
        ball.age += dt;
        if (ball.held) {
            var k = Math.min(1, dt * 26), ox = ball.x, oy = ball.y;
            ball.x += (mouse.x - ball.x) * k; ball.y += (mouse.y - ball.y) * k;
            ball.vx += ((ball.x - ox) / dt - ball.vx) * 0.35; ball.vy += ((ball.y - oy) / dt - ball.vy) * 0.35;
            ball.r = Math.min(20, ball.r + dt * 5);
            return;
        }
        var before = ball.y;
        ball.vy += 1500 * dt;
        ball.x += ball.vx * dt; ball.y += ball.vy * dt;
        if (ball.x < ball.r || ball.x > W - ball.r) { ball.vx *= -0.4; ball.x = Math.max(ball.r, Math.min(W - ball.r, ball.x)); }
        if (ball.vy <= 0) return;
        var hit = ledges.concat(ground).find(function(l) {
            var y = l.y - ball.r * 0.6;
            return ball.x > l.x && ball.x < l.x + l.w && before <= y + 2 && ball.y >= y;
        });
        if (hit) { ball.y = hit.y - ball.r * 0.6; splat(hit); }
    }
    function drawBall() {
        var g = ctx.createRadialGradient(ball.x - ball.r * 0.35, ball.y - ball.r * 0.4, ball.r * 0.1, ball.x, ball.y, ball.r);
        g.addColorStop(0, '#ffffff'); g.addColorStop(0.65, '#eeebff'); g.addColorStop(1, '#b9b1e6');
        ctx.globalAlpha = 1; ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(ball.x, ball.y, ball.r, 0, 6.3); ctx.fill();
    }

    function burst(x, y, n, power) {
        for (var i = 0; i < n && flakes.length < MAX_FLAKES; i++) {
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
        // In front of a card the snow hangs a little over its edge.
        for (i = n - 1; i >= 0; i--) {
            var hang = l.h[i] > 0.6 ? (l.front ? Math.min(5, l.h[i] * 0.35) * (0.65 + 0.35 * Math.sin(i * 0.9)) : 1.5) : 0;
            ctx.lineTo(Math.min(l.x + i * STEP, l.x + l.w), l.y + corner(l, i) + hang);
        }
        ctx.closePath();
        var shade = ctx.createLinearGradient(0, l.y - l.max, 0, l.y + 5);
        shade.addColorStop(0, '#ffffff'); shade.addColorStop(1, light ? '#dcd6fa' : '#cdc6f0');
        ctx.fillStyle = shade;
        ctx.fill();
    }

    function tick(now) {
        raf = requestAnimationFrame(tick);
        var dt = Math.min(0.05, (now - last) / 1000 || 0.016);
        var took = now - last;
        last = now; frame++;
        if (frame % 20 === 0) {
            if ((document.documentElement.dataset.theme === 'light') !== light) paint();
            canvas.hidden = topCanvas.hidden = !!document.querySelector('.modal-overlay.active');
        }
        if (canvas.hidden) return;
        if (dirty || frame % 45 === 0) measure();
        else if (now - moved < 500) ledges.forEach(function(l) { if (l.front) place(l); }); // cards tilt and lift under the pointer

        // On a slow device draw fewer flakes rather than slow the page down.
        slow += took > 24 && took < 200 ? 1 : slow > 0 ? -1 : 0;
        if (slow > 90 && limit > 28) { limit = Math.max(28, Math.round(wanted() / 2)); slow = 0; resize(); }

        gust *= Math.pow(0.35, dt);
        wind += ((Math.sin(now / 9000) * 9 + gust) - wind) * Math.min(1, dt * 2);

        for (var t = 1; t < trail.length; t++) sweep(trail[t - 1].x, trail[t - 1].y, trail[t].x, trail[t].y, dt / (trail.length - 1));
        if (trail.length > 1) trail = [trail[trail.length - 1]];
        if (ball) moveBall(dt);

        var target = wanted(), steady = 0;
        [front, back].forEach(function(c) {
            ctx = c;
            c.setTransform(dpr, 0, 0, dpr, 0, 0);
            c.clearRect(0, 0, W, H);
            c.globalAlpha = 0.96;
            if (light) { c.shadowColor = 'rgba(109,90,205,.4)'; c.shadowBlur = 4; }
        });
        ledges.concat(ground).forEach(function(l) { if (l.wake > 0) relax(l); });
        ledges.forEach(function(l) { ctx = l.front ? front : back; if (!l.front || l.side) drawPile(l); });
        // What scrolls goes under the top bar, not over it.
        ctx = front;
        ctx.save(); ctx.beginPath(); ctx.rect(0, clipTop, W, H); ctx.clip();
        ledges.forEach(function(l) { if (l.front && !l.side) drawPile(l); });
        ctx.restore();
        ctx = back; drawPile(ground);
        front.shadowBlur = back.shadowBlur = 0;

        for (var i = flakes.length - 1; i >= 0; i--) {
            var f = flakes[i];
            f.sway += dt * (0.6 + f.depth); f.turn += f.spin * dt;
            var dx = f.x - mouse.x, dy = f.y - mouse.y, d = dx * dx + dy * dy;
            if (!f.heavy && d < REACH * REACH && d > 1) {
                d = Math.sqrt(d);
                var push = (1 - d / REACH) * 420 * dt;
                f.vx += dx / d * push; f.vy += dy / d * push;
            }
            var drag = Math.pow(0.12, dt);
            if (f.heavy) f.vy += 620 * dt;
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

            var overSide = sidebar && f.x > sidebar.left && f.x < sidebar.right;
            if (overSide && f.depth < 0.3) continue; // hidden behind the sidebar
            ctx = f.heavy || overSide ? front : back;
            ctx.globalAlpha = f.alpha * (f.life > 0 ? Math.min(1, f.life) : 1);
            if (f.kind === 2) {
                ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.turn);
                ctx.drawImage(sprites[2], -f.size / 2, -f.size / 2, f.size, f.size);
                ctx.restore();
            } else ctx.drawImage(sprites[f.kind], f.x - f.size / 2, f.y - f.size / 2, f.size, f.size);
        }
        while (steady < target) { flakes.push(newFlake(frame < 3)); steady++; }
        if (ball) { ctx = front; drawBall(); }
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
            var made = ['snow', 'snowTop'].map(function(id) {
                var c = document.createElement('canvas');
                c.id = id;
                c.setAttribute('aria-hidden', 'true');
                return document.body.appendChild(c);
            });
            canvas = made[0]; topCanvas = made[1];
            back = canvas.getContext('2d'); front = topCanvas.getContext('2d');
            var lastX = null;
            addEventListener('resize', resize);
            addEventListener('scroll', function() { dirty = true; }, { passive: true, capture: true });
            document.addEventListener('pagechange', function() { dirty = true; });
            document.addEventListener('visibilitychange', run);
            document.addEventListener('pointermove', function(e) {
                if (raf) { trail.push({ x: e.clientX, y: e.clientY }); moved = performance.now(); }
                if (e.pointerType !== 'mouse') return;
                if (lastX !== null) gust = Math.max(-120, Math.min(120, gust + (e.clientX - lastX) * 0.35));
                lastX = mouse.x = e.clientX; mouse.y = e.clientY;
            }, { passive: true });
            document.documentElement.addEventListener('pointerleave', function() { mouse.x = mouse.y = -999; lastX = null; trail = []; });
            document.addEventListener('pointerdown', function(e) {
                trail = [];
                if (!raf || canvas.hidden) return;
                burst(e.clientX, e.clientY, 9, 130);
                var el = e.target.closest(ANY_LEDGE);
                if (el) shake(el);
                else if (e.pointerType === 'mouse' && e.button === 0 && e.target.closest('#page-home')) {
                    mouse.x = e.clientX; mouse.y = e.clientY;
                    rollBall(e.clientX, e.clientY);
                }
            }, { passive: true });
            document.addEventListener('mousedown', function(e) {
                if (!ball || !ball.held) return;
                e.preventDefault(); // no text selection while rolling
                if (document.activeElement) document.activeElement.blur();
            });
            ['pointerup', 'pointercancel', 'blur'].forEach(function(n) { addEventListener(n, throwBall); });
        }
        paint(); resize();
        flakes = []; trail = []; ball = null; frame = 0; slow = 0;
        run();
    }

    function toggleSnow() {
        var on = !isOn();
        try { localStorage.setItem('snow', on ? 'on' : 'off'); } catch (e) { /* private mode: lasts for this page only */ }
        if (on) start();
        else { cancelAnimationFrame(raf); raf = 0; if (canvas) [back, front].forEach(function(c) { c.clearRect(0, 0, W, H); }); }
        showState();
    }
    function showState() {
        var b = document.getElementById('snowBtn');
        if (b) { b.classList.toggle('on', isOn()); b.setAttribute('aria-pressed', isOn()); }
    }

    showState();
    // After the first paint, so it never delays the page itself.
    if (document.readyState === 'complete') start(); else addEventListener('load', start);
    return { countUp: countUp, toggleSnow: toggleSnow, _snow: function() { return { flakes: flakes.length, on: !!raf, ledges: ledges, ground: ground, ball: ball }; } };
})();
