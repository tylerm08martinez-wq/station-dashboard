'use strict';

// Schedule Planner picture: the phone-shaped PNG the Copy picture button makes.
// A wide screenshot shrinks on a phone until nobody can read it, so this draws
// its own, 560 wide, always in light colors.
//
// model()  planner state -> what the picture says. Pure.
// layout() model -> sizes and drawing ops. Pure, given a text measurer.
// paint()  ops -> a canvas 2d context.
//
// Dual-loadable: window.SchedulePicture / require('./lib/schedule-picture').

(function (root, factory) {
  const node = typeof module !== 'undefined' && module.exports;
  const api = factory(node ? require('./schedule-planner') : root.SchedulePlanner);
  if (node) module.exports = api;
  if (root) root.SchedulePicture = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (P) {

  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const FONT = '"Segoe UI", Arial, sans-serif';
  const WIDTH = 560;
  // Email pastes a picture one screen pixel per pixel, so the copied one is 700
  // wide: it fits an email without resizing and still reads on a phone. The
  // saved file is sharper, because nothing pastes it at full size.
  const COPY_SCALE = 1.25;
  const SAVE_SCALE = 2;
  // The tallest the picture gets before rows reach their shortest: one week
  // stays short enough for an email, two weeks still fill a phone's width.
  const MAX_H = { one: 900, many: 1200 };
  const NAME_W = 119;
  const COL_W = (WIDTH - NAME_W) / 7;

  // The same fills as schedule.html's --sp-* tokens; a test holds them together.
  const FILL = {
    A: '#d92d20', B: '#f08c00', C: '#f2c94c', ME: '#2563eb', DMG: '#23873f', XP: '#7c3aed',
    999: '#6b7280', LC: '#0b7c87', OG: '#8d5a3b', FL: '#db2777', ITQA: '#1e3a8a', BW: '#84cc16',
  };
  const DARK_INK = { B: true, C: true, BW: true };
  const C = {
    purple: '#4D148C', head: '#2d0a57', headLine: '#6b4a92', white: '#ffffff', updated: '#e6dbf6',
    ink: '#16132a', stripe: '#e6dff3', line: '#bcbdcb', off: '#5c5f70', vacA: '#f4effc', vacB: '#d3c4ec',
  };

  function md(date) { return Number(date.slice(5, 7)) + '/' + Number(date.slice(8, 10)); }
  function dayLabel(date) { return DAYS[P.weekdayOf(date)] + ' ' + md(date); }
  function clock(d) {
    const m = d.getMinutes();
    return (d.getHours() % 12 || 12) + ':' + (m < 10 ? '0' : '') + m + (d.getHours() < 12 ? ' AM' : ' PM');
  }

  function cellOf(r) {
    if (r.kind === 'area') return { kind: 'area', areas: r.areas.slice() };
    if (r.kind === 'open') return { kind: 'open' };
    return { kind: r.label === 'VAC' ? 'vac' : 'off' };
  }

  // model(state, { regular, dates, order, now })
  //   dates: P.rangeDates() entries, not used for the regular schedule.
  //   order: person ids, the row order on screen. now: a local Date.
  function model(state, opts) {
    const regular = !!opts.regular;
    const cols = regular
      ? [0, 1, 2, 3, 4, 5, 6].map(function (wd) { return { weekday: wd, day: DAYS[wd], date: '' }; })
      : opts.dates.map(function (d) { return { iso: d.date, weekday: d.weekday, day: DAYS[d.weekday], date: md(d.date) }; });
    const byId = Object.create(null);
    (state.people || []).forEach(function (p) { byId[p.id] = p; });
    const people = opts.order.map(function (id) { return byId[id]; }).filter(Boolean);
    let unfilled = 0;
    const blocks = [];
    for (let i = 0; i < cols.length; i += 7) {
      const part = cols.slice(i, i + 7);
      blocks.push({
        cols: part.map(function (c) { return { day: c.day, date: c.date }; }),
        rows: people.map(function (p) {
          return {
            name: p.name,
            cells: part.map(function (c) {
              const cell = cellOf(regular ? P.resolveRegular(state, p.id, c.weekday) : P.resolve(state, p.id, c.iso));
              if (cell.kind === 'open') unfilled += 1;
              return cell;
            }),
          };
        }),
      });
    }
    const first = cols[0], last = cols[cols.length - 1];
    return {
      title: regular ? 'Regular schedule, every week'
        : 'Schedule: ' + dayLabel(first.iso) + (last === first ? '' : ' to ' + dayLabel(last.iso)),
      updated: 'Updated ' + DAYS[opts.now.getDay()] + ' ' + (opts.now.getMonth() + 1) + '/' + opts.now.getDate() + ', ' + clock(opts.now),
      blocks: blocks,
      unfilled: unfilled,
    };
  }

  function font(size, weight) { return weight + ' ' + size + 'px ' + FONT; }

  // layout(model, measure) -> { width, height, ops }. measure(text, font) -> px.
  function layout(m, measure) {
    const ops = [];
    const tight = m.blocks.length > 1;
    const S = tight ? { head: 46, day: 18, date: 16, most: 40 } : { head: 58, day: 20, date: 17, most: 54 };
    const rowCount = m.blocks.reduce(function (n, b) { return n + b.rows.length; }, 0);
    const room = (tight ? MAX_H.many : MAX_H.one) - 78 - m.blocks.length * S.head - (m.blocks.length - 1) * 10;
    S.row = Math.max(32, Math.min(S.most, Math.floor(room / (rowCount || 1))));
    // Even, so half a chip lands on a whole pixel.
    S.chip = 2 * Math.round((S.row * 0.8 - 1) / 2);
    S.half = Math.floor((S.row - 5) / 2);
    S.halfText = Math.min(17, S.half - 1);

    function rect(x, y, w, h, fill, r) { ops.push({ op: 'rect', x: x, y: y, w: w, h: h, fill: fill, r: r || 0 }); }
    function fit(text, size, weight, max, min) {
      while (size > min && measure(text, font(size, weight)) > max) size -= 1;
      return size;
    }
    // cy is the middle of the capitals, so text sits centered in its box.
    function write(text, x, cy, size, weight, color, align) {
      ops.push({ op: 'text', text: text, x: x, y: cy + size * 0.35, font: font(size, weight), color: color, align: align || 'center' });
    }
    function clipTo(text, size, max) {
      if (measure(text, font(size, 700)) <= max) return text;
      let t = text;
      while (t.length > 1 && measure(t + '…', font(size, 700)) > max) t = t.slice(0, -1);
      return t + '…';
    }
    function chip(code, x, y, h, want) {
      const w = COL_W - 7;
      rect(x + 3.5, y, w, h, FILL[code] || FILL[999], 7);
      write(code, x + COL_W / 2, y + h / 2, fit(code, want, 700, w - 6, 9), 700, DARK_INK[code] ? '#2b1a00' : C.white);
    }
    function name(text, cy) {
      const max = NAME_W - 10 - 6;
      const size = fit(text, 20, 700, max, 15);
      const cut = text.lastIndexOf(' ');
      if (measure(text, font(size, 700)) <= max || cut < 1) {
        write(clipTo(text, size, max), 10, cy, size, 700, C.ink, 'left');
        return;
      }
      write(clipTo(text.slice(0, cut), 15, max), 10, cy - 8, 15, 700, C.ink, 'left');
      write(clipTo(text.slice(cut + 1), 15, max), 10, cy + 8, 15, 700, C.ink, 'left');
    }

    let y = 78;
    rect(0, 0, WIDTH, y, C.purple);
    write(m.title, 12, 28, fit(m.title, 29, 700, WIDTH - 24, 16), 700, C.white, 'left');
    write(m.updated, 12, 57, 17, 400, C.updated, 'left');

    m.blocks.forEach(function (b, bi) {
      if (bi) y += 10;
      const right = NAME_W + b.cols.length * COL_W;
      rect(0, y, WIDTH, S.head, C.head);
      b.cols.forEach(function (c, ci) {
        const cx = NAME_W + ci * COL_W + COL_W / 2;
        rect(NAME_W + ci * COL_W, y, 1, S.head, C.headLine);
        if (c.date) {
          write(c.day, cx, y + S.head * 0.31, S.day, 700, C.white);
          write(c.date, cx, y + S.head * 0.71, S.date, 700, C.white);
        } else {
          write(c.day, cx, y + S.head / 2, S.day, 700, C.white);
        }
      });
      y += S.head;
      const top = y;
      b.rows.forEach(function (row, ri) {
        rect(0, y, right, S.row, ri % 2 ? C.stripe : C.white);
        name(row.name, y + S.row / 2);
        row.cells.forEach(function (cell, ci) {
          const x = NAME_W + ci * COL_W, cx = x + COL_W / 2, cy = y + S.row / 2;
          if (cell.kind === 'area' && cell.areas.length > 1) {
            chip(cell.areas[0], x, cy - 1 - S.half, S.half, S.halfText);
            chip(cell.areas[1], x, cy + 1, S.half, S.halfText);
          } else if (cell.kind === 'area') {
            chip(cell.areas[0], x, cy - S.chip / 2, S.chip, 20);
          } else if (cell.kind === 'vac') {
            ops.push({ op: 'stripes', x: x, y: y, w: COL_W, h: S.row, a: C.vacA, b: C.vacB });
            write('VAC', cx, cy, 17, 700, C.purple);
          } else if (cell.kind === 'off') {
            write('off', cx, cy, 17, 400, C.off);
          }
        });
        y += S.row;
        rect(0, y - 1, right, 1, C.line);
      });
      for (let i = 1; i <= b.cols.length; i++) rect(NAME_W + i * COL_W - 1, top, 1, y - top, C.line);
      rect(NAME_W - 3, top, 3, y - top, C.purple);
    });
    return { width: WIDTH, height: y, ops: ops };
  }

  function roundPath(ctx, o) {
    const r = Math.min(o.r, o.w / 2, o.h / 2), x2 = o.x + o.w, y2 = o.y + o.h;
    ctx.beginPath();
    ctx.moveTo(o.x + r, o.y);
    ctx.arcTo(x2, o.y, x2, y2, r);
    ctx.arcTo(x2, y2, o.x, y2, r);
    ctx.arcTo(o.x, y2, o.x, o.y, r);
    ctx.arcTo(o.x, o.y, x2, o.y, r);
    ctx.closePath();
  }

  function paint(ctx, laid) {
    ctx.fillStyle = C.white;
    ctx.fillRect(0, 0, laid.width, laid.height);
    ctx.textBaseline = 'alphabetic';
    laid.ops.forEach(function (o) {
      if (o.op === 'rect') {
        ctx.fillStyle = o.fill;
        if (o.r) { roundPath(ctx, o); ctx.fill(); } else ctx.fillRect(o.x, o.y, o.w, o.h);
      } else if (o.op === 'text') {
        ctx.font = o.font;
        ctx.fillStyle = o.color;
        ctx.textAlign = o.align;
        ctx.fillText(o.text, o.x, o.y);
      } else if (o.op === 'stripes') {
        ctx.save();
        ctx.beginPath();
        ctx.rect(o.x, o.y, o.w, o.h);
        ctx.clip();
        ctx.fillStyle = o.a;
        ctx.fillRect(o.x, o.y, o.w, o.h);
        ctx.strokeStyle = o.b;
        ctx.lineWidth = 8;
        for (let x = o.x - o.h; x < o.x + o.w + o.h; x += 22) {
          ctx.beginPath();
          ctx.moveTo(x, o.y + o.h + 4);
          ctx.lineTo(x + o.h + 8, o.y - 4);
          ctx.stroke();
        }
        ctx.restore();
      }
    });
  }

  // draw(canvas, model, scale): sizes the canvas and paints it.
  function draw(canvas, m, scale) {
    const ctx = canvas.getContext('2d');
    const laid = layout(m, function (text, f) { ctx.font = f; return ctx.measureText(text).width; });
    canvas.width = Math.round(laid.width * scale);
    canvas.height = Math.round(laid.height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    paint(ctx, laid);
    return canvas;
  }

  return { model: model, layout: layout, paint: paint, draw: draw, FILL: FILL, WIDTH: WIDTH, COPY_SCALE: COPY_SCALE, SAVE_SCALE: SAVE_SCALE };
});
