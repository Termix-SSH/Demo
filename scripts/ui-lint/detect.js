// Static UI detectors. Runs inside a page or a plugin frame for
// scripts/ui-lint/walk.ts and sets globalThis.__uiLint. Plain JS so tsx adds
// no helpers. Each issue: { category, rule, name, tag, role, path, rect,
// detail, other }.
(() => {
  const INTERACTIVE = [
    "button",
    "a[href]",
    "[role=button]",
    "[role=link]",
    "[role=menuitem]",
    "[role=menuitemcheckbox]",
    "[role=menuitemradio]",
    "[role=tab]",
    "[role=checkbox]",
    "[role=switch]",
    "[role=radio]",
    "[role=combobox]",
    "[role=option]",
    "input:not([type=hidden])",
    "select",
    "textarea",
    "[tabindex]:not([tabindex='-1'])",
  ].join(",");
  // Widgets that draw their own world; their insides are not page controls.
  const FOREIGN =
    ".xterm, .cm-editor, .monaco-editor, canvas, video, [data-novnc], .noVNC_container, svg, .react-flow__renderer, .leaflet-container";
  const FLOATING =
    "[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [role=tooltip], [data-radix-popper-content-wrapper], [data-sonner-toaster], [cmdk-root]";
  // A group whose members may touch: segmented controls, tabs, joined buttons.
  const GROUP =
    "[role=group], [role=radiogroup], [role=tablist], [role=menubar], [role=listbox], [role=menu], [role=tree], [role=grid], [data-slot=segmented], [data-slot=view-toggle], [data-slot=button-group], [data-slot=tab-strip], [data-slot=toggle-group], [cmdk-list]";
  const KEY =
    /^[a-z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_-]*)+$|\{\{\s*[a-zA-Z_]+\s*\}\}/;
  // Last parts that make a dotted word a file or address, not a locale key.
  const NOT_KEY_END =
    /\.(com|net|org|io|site|dev|app|local|lan|internal|home|arpa|json|jsonc|js|mjs|cjs|ts|tsx|sh|bash|zsh|fish|conf|cfg|ini|log|txt|yaml|yml|toml|md|py|rb|go|rs|html|css|png|jpg|jpeg|gif|svg|webp|ico|pem|crt|key|pub|gz|tgz|zip|tar|xz|bz2|deb|rpm|iso|img|qcow2|service|socket|timer|d|db|sqlite|sql|bak|env|lock|pid|sock|tmp|old|new|orig|dist|example|test|invalid|localhost|so|dll|exe|bin|cfg|xml|csv|tsv|pdf|ovpn|wg|tmxplug|x|y|z)$/i;

  const vw = () => window.innerWidth;
  const vh = () => window.innerHeight;

  /** Drawn, though maybe scrolled or clipped out of sight. */
  function rendered(el) {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (
      el.checkVisibility &&
      !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    )
      return false;
    return !el.closest("[aria-hidden=true], [inert], [hidden]");
  }

  /** Hidden under an InlineView, which always covers the area it sits on. */
  function underOverlay(el, r) {
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    for (const o of document.querySelectorAll("[data-overlay]")) {
      if (o.contains(el)) continue;
      const or = o.getBoundingClientRect();
      if (x >= or.left && x <= or.right && y >= or.top && y <= or.bottom)
        return true;
    }
    return false;
  }

  function isShown(el) {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (
      el.checkVisibility &&
      !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    )
      return false;
    if (el.closest("[aria-hidden=true], [inert], [hidden]")) return false;
    if (underOverlay(el, r)) return false;
    // Cut away whole by a clipping parent (a collapsed sidebar) or off the window.
    const v = visibleRect(el);
    return v.width >= 2 && v.height >= 2;
  }

  function name(el) {
    const by = el.getAttribute("aria-labelledby");
    let text = "";
    if (by) {
      text = by
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
    }
    text =
      text ||
      el.getAttribute("aria-label") ||
      (el.labels && el.labels[0] ? el.labels[0].textContent : "") ||
      el.getAttribute("title") ||
      (el.tagName === "INPUT" || el.tagName === "TEXTAREA"
        ? el.getAttribute("placeholder") || el.getAttribute("type") || ""
        : el.textContent) ||
      el.getAttribute("alt") ||
      "";
    text = String(text).trim().replace(/\s+/g, " ");
    if (!text) {
      const icon = el.querySelector("svg[class*='lucide-']");
      const cls = icon ? String(icon.getAttribute("class") || "") : "";
      const m = /lucide-([a-z0-9-]+)/.exec(cls.replace("lucide-icon", ""));
      if (m) text = `icon ${m[1]}`;
    }
    return text.slice(0, 80);
  }

  function cssPath(el) {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && parts.length < 5) {
      let part = node.tagName.toLowerCase();
      if (node.id && !/\d{3,}|:/.test(node.id)) {
        parts.unshift(`${part}#${node.id}`);
        break;
      }
      const slot = node.getAttribute("data-slot");
      if (slot) part += `[data-slot="${slot}"]`;
      else {
        const parent = node.parentElement;
        if (parent) {
          const same = Array.from(parent.children).filter(
            (c) => c.tagName === node.tagName,
          );
          if (same.length > 1)
            part += `:nth-of-type(${same.indexOf(node) + 1})`;
        }
      }
      parts.unshift(part);
      node = node.parentElement;
    }
    return parts.join(" > ");
  }

  const box = (r) => ({
    x: Math.round(r.left),
    y: Math.round(r.top),
    w: Math.round(r.width),
    h: Math.round(r.height),
  });

  /** The source file that rendered an element, from React's dev stack. */
  function sourceOf(el) {
    const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
    let fiber = key ? el[key] : null;
    for (let i = 0; fiber && i < 40; i++, fiber = fiber.return) {
      const stack = fiber._debugStack && fiber._debugStack.stack;
      if (!stack) continue;
      for (const line of String(stack).split("\n").slice(1)) {
        const m = /(https?:\/\/[^\s)]+?):\d+:\d+/.exec(line);
        if (!m) continue;
        const url = m[1].replace(/^https?:\/\/[^/]+/, "").split("?")[0];
        if (/node_modules|react-dom|react\/|jsx-dev-runtime|chunk-/.test(url))
          continue;
        return url;
      }
    }
    return null;
  }

  function describe(el, extra) {
    const source = sourceOf(el);
    return {
      name: name(el) || el.tagName.toLowerCase(),
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role") || "",
      path: cssPath(el),
      rect: box(el.getBoundingClientRect()),
      ...(source ? { source } : {}),
      ...extra,
    };
  }

  function clips(cs) {
    return /(hidden|clip|auto|scroll)/.test(cs.overflowX + cs.overflowY);
  }

  /** The part of an element not cut away by clipping ancestors or the viewport. */
  function visibleRect(el) {
    const r = el.getBoundingClientRect();
    let left = Math.max(r.left, 0);
    let top = Math.max(r.top, 0);
    let right = Math.min(r.right, vw());
    let bottom = Math.min(r.bottom, vh());
    for (
      let p = el.parentElement;
      p && p !== document.body;
      p = p.parentElement
    ) {
      const cs = getComputedStyle(p);
      if (!clips(cs)) continue;
      const pr = p.getBoundingClientRect();
      left = Math.max(left, pr.left);
      top = Math.max(top, pr.top);
      right = Math.min(right, pr.right);
      bottom = Math.min(bottom, pr.bottom);
    }
    return {
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
    };
  }

  function bgOf(el) {
    for (let p = el; p; p = p.parentElement) {
      const c = getComputedStyle(p).backgroundColor;
      if (!isClear(c)) return c;
    }
    return "rgb(255, 255, 255)";
  }

  function isClear(color) {
    if (!color || color === "transparent") return true;
    // rgba(r, g, b, a) or any color function with "/ a" (oklab, oklch, ...).
    const slash = /\/\s*([\d.]+)(%?)\s*\)$/.exec(color);
    if (slash) return parseFloat(slash[1]) / (slash[2] ? 100 : 1) < 0.1;
    const m = /rgba?\(([^)]+)\)/.exec(color);
    if (!m) return false;
    const parts = m[1].split(/[,\s/]+/).filter(Boolean);
    return parts.length === 4 && parseFloat(parts[3]) < 0.1;
  }

  /** Has a border or a fill that sets it apart from what is behind it. */
  function hasBox(el) {
    const cs = getComputedStyle(el);
    for (const side of ["Top", "Right", "Bottom", "Left"]) {
      if (
        parseFloat(cs[`border${side}Width`]) >= 1 &&
        cs[`border${side}Style`] !== "none" &&
        !isClear(cs[`border${side}Color`])
      )
        return true;
    }
    if (
      cs.boxShadow &&
      cs.boxShadow !== "none" &&
      /inset|0px 0px 0px 1px/.test(cs.boxShadow)
    )
      return true;
    const own = cs.backgroundColor;
    if (isClear(own)) return false;
    return own !== bgOf(el.parentElement);
  }

  /** A border on one side, or a fill, so that edge is visible. */
  function edgeBox(el, side) {
    const cs = getComputedStyle(el);
    if (
      parseFloat(cs[`border${side}Width`]) >= 1 &&
      cs[`border${side}Style`] !== "none" &&
      !isClear(cs[`border${side}Color`])
    )
      return true;
    const own = cs.backgroundColor;
    return !isClear(own) && own !== bgOf(el.parentElement);
  }

  function controls(scope) {
    const out = [];
    for (const el of scope.querySelectorAll(INTERACTIVE)) {
      if (el.closest(FOREIGN) && !el.matches("canvas")) continue;
      if (el.matches(":disabled, [aria-disabled=true]")) continue;
      if (!isShown(el)) continue;
      // Native inputs hidden under a custom control.
      const cs = getComputedStyle(el);
      if (parseFloat(cs.opacity) === 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      out.push(el);
    }
    // Keep the outermost of nested controls: an icon button inside a link row
    // is checked on its own, but a span[tabindex] inside a button is not.
    return out.filter(
      (el) =>
        !out.some(
          (o) =>
            o !== el &&
            o.contains(el) &&
            o.matches("button, a, [role=button]") &&
            !el.matches("button, a, input, select, textarea"),
        ),
    );
  }

  function sameGroup(a, b) {
    const ga = a.closest(GROUP);
    if (ga && ga === b.closest(GROUP)) return true;
    // Joined buttons: siblings in a row with square touching corners.
    if (a.parentElement !== b.parentElement) return false;
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    const aligned =
      Math.abs(ra.top - rb.top) <= 1 && Math.abs(ra.height - rb.height) <= 1;
    if (!aligned) return false;
    const [left, right] = ra.left <= rb.left ? [a, b] : [b, a];
    const lr = getComputedStyle(left);
    const rr = getComputedStyle(right);
    return (
      parseFloat(lr.borderTopRightRadius) <= 1 &&
      parseFloat(lr.borderBottomRightRadius) <= 1 &&
      parseFloat(rr.borderTopLeftRadius) <= 1 &&
      parseFloat(rr.borderBottomLeftRadius) <= 1
    );
  }

  /** An edge strip or resize handle: long and thin on purpose. */
  function strip(r) {
    return (
      (r.height >= 200 && r.width <= 24) || (r.width >= 200 && r.height <= 8)
    );
  }

  /**
   * Two panes side by side (sidebar and content, top bar and body): the panes
   * touch by design, not the controls in them.
   */
  function paneSplit(a, b, horizontal) {
    let lca = a.parentElement;
    while (lca && !lca.contains(b)) lca = lca.parentElement;
    if (!lca) return false;
    const branch = (el) => {
      let n = el;
      while (n.parentElement && n.parentElement !== lca) n = n.parentElement;
      return n.getBoundingClientRect();
    };
    const ba = branch(a);
    const bb = branch(b);
    return horizontal
      ? ba.height >= vh() / 2 && bb.height >= vh() / 2
      : ba.width >= vw() / 2 && bb.width >= vw() / 2;
  }

  /** A drop shadow that draws something: not inset, not clear, not zero sized. */
  function visibleShadow(value) {
    if (!value || value === "none") return false;
    return value.split(/,(?![^(]*\))/).some((part) => {
      if (/inset/.test(part) || /transparent/.test(part)) return false;
      const color = /[a-z]+\([^)]*\)/.exec(part);
      if (color && /[,/]\s*0(\.0+)?%?\s*\)$/.test(color[0])) return false;
      const sizes =
        part.replace(/[a-z]+\([^)]*\)/, "").match(/-?[\d.]+px/g) || [];
      return sizes.some((n) => parseFloat(n) !== 0);
    });
  }

  /** The nearest fixed or sticky ancestor, or null for the page flow. */
  function layer(el) {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const p = getComputedStyle(n).position;
      if (p === "fixed" || p === "sticky") return n;
    }
    return null;
  }

  /** A card wide button and a control on the same card. */
  function sameCard(a, b) {
    const card = a.closest("[data-slot=card]");
    if (!card || card !== b.closest("[data-slot=card]")) return false;
    const cw = card.getBoundingClientRect().width;
    return [a, b].some((el) => el.getBoundingClientRect().width >= cw * 0.9);
  }

  /** Rows stacked into a list: same left edge and width. */
  function listRows(ra, rb) {
    return (
      Math.abs(ra.left - rb.left) <= 2 && Math.abs(ra.width - rb.width) <= 2
    );
  }

  function touching(list, issues) {
    const rects = list.map((el) => el.getBoundingClientRect());
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        if (a.contains(b) || b.contains(a)) continue;
        const ra = rects[i];
        const rb = rects[j];
        if (strip(ra) || strip(rb)) continue;
        const xGap = Math.max(rb.left - ra.right, ra.left - rb.right);
        const yGap = Math.max(rb.top - ra.bottom, ra.top - rb.bottom);
        const xOver = -xGap;
        const yOver = -yGap;
        let kind = null;
        if (xGap < 0 && yGap < 0) {
          if (Math.min(xOver, yOver) < 1) continue;
          // A small control drawn inside a field (clear, reveal, unit).
          const inside = (r, o) =>
            r.left >= o.left - 1 &&
            r.right <= o.right + 1 &&
            r.top >= o.top - 1 &&
            r.bottom <= o.bottom + 1;
          if (
            (inside(ra, rb) && b.matches("input, textarea, [role=combobox]")) ||
            (inside(rb, ra) && a.matches("input, textarea, [role=combobox]"))
          )
            continue;
          // One drawn over the other on purpose (a row with an action on top).
          if (inside(ra, rb) || inside(rb, ra)) {
            const big = inside(ra, rb) ? b : a;
            if (
              !hasBox(big) ||
              big.matches("[role=row], [role=option], [role=treeitem], li *")
            )
              continue;
          }
          // Content scrolling under a fixed or sticky bar is not an overlap.
          if (layer(a) !== layer(b)) continue;
          kind = "overlap";
        } else if (xGap >= 0 && xGap < 2 && yOver > 2) kind = "touching";
        else if (yGap >= 0 && yGap < 2 && xOver > 2) {
          if (listRows(ra, rb)) continue;
          kind = "touching";
        } else continue;
        if (sameGroup(a, b)) continue;
        if (sameCard(a, b)) continue;
        if (kind === "touching" && paneSplit(a, b, xGap >= 0)) continue;
        if (kind === "touching") {
          // Only a line or fill on the touching edges reads as two boxes touching.
          const horizontal = xGap >= 0;
          const [first, second] = horizontal
            ? ra.left <= rb.left
              ? [a, b]
              : [b, a]
            : ra.top <= rb.top
              ? [a, b]
              : [b, a];
          const edgeA = horizontal ? "Right" : "Bottom";
          const edgeB = horizontal ? "Left" : "Top";
          if (!edgeBox(first, edgeA) && !edgeBox(second, edgeB)) continue;
        }
        issues.push({
          category: "touching-or-overlapping",
          rule: kind,
          ...describe(a),
          other: describe(b),
          detail: `${kind === "overlap" ? "overlaps" : "touches"} "${name(b)}" (gap ${Math.round(Math.max(xGap, yGap))} px)`,
        });
      }
    }
  }

  function clipped(issues, list) {
    // Text cut off without an ellipsis.
    const textual = document.querySelectorAll(
      "button, a, label, span, p, h1, h2, h3, h4, h5, h6, td, th, li, dt, dd, [role=tab], [role=menuitem], [data-slot]",
    );
    for (const el of textual) {
      if (el.closest(FOREIGN)) continue;
      const own = Array.from(el.childNodes).some(
        (n) => n.nodeType === 3 && n.textContent.trim().length > 1,
      );
      if (!own) continue;
      if (el.scrollWidth <= el.clientWidth + 1 || el.clientWidth === 0)
        continue;
      const cs = getComputedStyle(el);
      if (/auto|scroll/.test(cs.overflowX)) continue;
      if (!isShown(el)) continue;
      if (/hidden|clip/.test(cs.overflowX)) {
        if (cs.textOverflow === "ellipsis") continue;
        // Line clamped text ends with its own ellipsis.
        if (cs.webkitLineClamp && cs.webkitLineClamp !== "none") continue;
        issues.push({
          category: "clipped",
          rule: "text-cut",
          ...describe(el),
          detail: `text needs ${el.scrollWidth} px but has ${el.clientWidth} px and no ellipsis`,
        });
      }
    }
    // Controls cut by an overflow hidden parent, or stuck past the viewport.
    for (const el of list) {
      const r = el.getBoundingClientRect();
      let cut = null;
      for (
        let p = el.parentElement;
        p && p !== document.body;
        p = p.parentElement
      ) {
        const cs = getComputedStyle(p);
        const ox = cs.overflowX;
        const oy = cs.overflowY;
        if (/auto|scroll/.test(ox + oy)) break;
        if (!/hidden|clip/.test(ox + oy)) continue;
        const pr = p.getBoundingClientRect();
        const over = {
          left: pr.left - r.left,
          right: r.right - pr.right,
          top: pr.top - r.top,
          bottom: r.bottom - pr.bottom,
        };
        const worst = Math.max(over.left, over.right, over.top, over.bottom);
        const partly =
          r.right > pr.left + 2 &&
          r.left < pr.right - 2 &&
          r.bottom > pr.top + 2 &&
          r.top < pr.bottom - 2;
        if (worst > 3 && partly) {
          // Rows in a list that ends mid row are only scrolled, not cut.
          if (
            over.bottom > 0 &&
            over.bottom < r.height &&
            el.closest("li, [role=row], [role=option], [role=treeitem]")
          )
            break;
          cut = { by: p, px: Math.round(worst) };
        }
        break;
      }
      if (cut) {
        issues.push({
          category: "clipped",
          rule: "cut-by-parent",
          ...describe(el),
          other: describe(cut.by),
          detail: `${cut.px} px of it is hidden by a parent with overflow hidden`,
        });
        continue;
      }
      const outX = r.right > vw() + 2 || r.left < -2;
      const outY = r.bottom > vh() + 2 || r.top < -2;
      const partly =
        r.right > 0 && r.left < vw() && r.bottom > 0 && r.top < vh();
      if ((outX || outY) && partly && !reachable(el, outX, outY)) {
        issues.push({
          category: "clipped",
          rule: "off-screen",
          ...describe(el),
          detail: `sticks out of the ${vw()}x${vh()} window and nothing scrolls to it`,
        });
      }
    }
  }

  function reachable(el, x, y) {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (
        x &&
        /auto|scroll/.test(cs.overflowX) &&
        p.scrollWidth > p.clientWidth
      )
        return true;
      if (
        y &&
        /auto|scroll/.test(cs.overflowY) &&
        p.scrollHeight > p.clientHeight
      )
        return true;
    }
    const doc = document.scrollingElement || document.documentElement;
    const dcs = getComputedStyle(document.body);
    if (
      x &&
      doc.scrollWidth > window.innerWidth &&
      !/hidden|clip/.test(dcs.overflowX)
    )
      return true;
    if (
      y &&
      doc.scrollHeight > window.innerHeight &&
      !/hidden|clip/.test(dcs.overflowY)
    )
      return true;
    return false;
  }

  function covered(list, issues) {
    for (const el of list) {
      const cs = getComputedStyle(el);
      if (cs.pointerEvents === "none") continue;
      const v = visibleRect(el);
      if (v.width < 4 || v.height < 4) continue;
      const cx = v.left + v.width / 2;
      const cy = v.top + v.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      if (!hit || hit === el || el.contains(hit)) continue;
      // A label that points at the control clicks it.
      const label = hit.closest("label");
      if (label && (label.control === el || label.contains(el))) continue;
      // An open menu, dialog or toast covers the page on purpose.
      const layer = hit.closest(FLOATING);
      if (layer && !layer.contains(el)) continue;
      // A control inside a frame shows the frame element as the hit only from outside.
      if (hit.contains(el) && getComputedStyle(hit).pointerEvents !== "none") {
        // The control sits under its own parent: it has pointer-events none above it.
        continue;
      }
      issues.push({
        category: "covered-target",
        rule: hit.tagName === "IFRAME" ? "covered-by-frame" : "covered",
        ...describe(el),
        other: describe(hit),
        detail: `a click on its center lands on ${hit.tagName.toLowerCase()} "${name(hit)}"`,
      });
    }
  }

  function inlineLink(el) {
    if (!el.matches("a")) return false;
    if (getComputedStyle(el).display !== "inline") return false;
    const parent = el.parentElement;
    if (!parent) return false;
    const text = (parent.textContent || "").trim().length;
    return text > (el.textContent || "").trim().length + 3;
  }

  /** A borderless input inside a field box that is big enough. */
  function fieldInBox(el) {
    if (!el.matches("input, textarea") || hasBox(el)) return false;
    let p = el.parentElement;
    for (let i = 0; p && i < 3; i++, p = p.parentElement) {
      const r = p.getBoundingClientRect();
      if (r.height >= 24 && r.width >= 24 && hasBox(p)) return true;
    }
    return false;
  }

  function tiny(list, issues) {
    const small = [];
    for (const el of list) {
      const r = el.getBoundingClientRect();
      if ((r.width >= 24 && r.height >= 24) || strip(r)) continue;
      if (inlineLink(el)) continue;
      if (fieldInBox(el)) continue;
      small.push(el);
    }
    const rects = new Map(list.map((el) => [el, el.getBoundingClientRect()]));
    const center = (r) => [r.left + r.width / 2, r.top + r.height / 2];
    const distToRect = ([x, y], r) => {
      const dx = Math.max(r.left - x, 0, x - r.right);
      const dy = Math.max(r.top - y, 0, y - r.bottom);
      return Math.hypot(dx, dy);
    };
    for (const el of small) {
      const r = rects.get(el);
      const c = center(r);
      // WCAG 2.5.8 spacing: a 24 px circle around it touches no other target.
      let crowded = null;
      for (const other of list) {
        if (other === el || other.contains(el) || el.contains(other)) continue;
        const o = rects.get(other);
        const otherSmall = small.includes(other);
        const d = otherSmall
          ? Math.hypot(c[0] - center(o)[0], c[1] - center(o)[1])
          : distToRect(c, o);
        if (d < (otherSmall ? 24 : 12)) {
          crowded = other;
          break;
        }
      }
      if (!crowded) continue;
      issues.push({
        category: "tiny-target",
        rule: "under-24px",
        ...describe(el),
        other: describe(crowded),
        detail: `${Math.round(r.width)}x${Math.round(r.height)} px with "${name(crowded)}" closer than 24 px`,
      });
    }
  }

  function textNodes(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const out = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n);
    return out;
  }

  function looksLikeKey(text) {
    const t = text.trim();
    if (
      t.length < 5 ||
      t.length > 80 ||
      /\s/.test(t.replace(/\{\{\s*\w+\s*\}\}/g, ""))
    ) {
      return /\{\{\s*[a-zA-Z_]+\s*\}\}/.test(t);
    }
    if (!KEY.test(t)) return false;
    if (/\{\{/.test(t)) return true;
    if (NOT_KEY_END.test(t)) return false;
    if (/^\d|^v\d/.test(t)) return false;
    const parts = t.split(".");
    // Hostnames and dotted ids are lowercase words; keys usually have a
    // camelCase or snake part, or at least three parts.
    return parts.some((p) => /[a-z][A-Z]|_/.test(p)) || parts.length >= 3;
  }

  function emptyOrBroken(issues) {
    for (const img of document.images) {
      if (!img.getAttribute("src") || !isShown(img)) continue;
      if (img.complete && img.naturalWidth === 0) {
        issues.push({
          category: "empty-or-broken",
          rule: "broken-image",
          ...describe(img),
          detail: `image did not load: ${String(img.getAttribute("src")).slice(0, 120)}`,
        });
      }
    }
    // Media and frames squashed into a strip while their box is large.
    for (const el of document.querySelectorAll(
      "iframe, canvas, video, object, embed",
    )) {
      if (!isShown(el) && el.tagName !== "IFRAME") continue;
      const r = el.getBoundingClientRect();
      const parent = el.parentElement;
      if (!parent || r.width < 100) continue;
      const pr = parent.getBoundingClientRect();
      if (
        r.height > 0 &&
        r.height < 40 &&
        pr.height >= 120 &&
        el.closest(FOREIGN.replace("canvas, video, ", "")) === null
      ) {
        if (el.matches(".xterm canvas, .xterm *")) continue;
        issues.push({
          category: "empty-or-broken",
          rule: "collapsed",
          ...describe(el),
          detail: `${Math.round(r.width)}x${Math.round(r.height)} px inside a ${Math.round(pr.width)}x${Math.round(pr.height)} px box`,
        });
      }
    }
    const seen = new Set();
    for (const node of textNodes(document.body)) {
      const parent = node.parentElement;
      if (
        !parent ||
        parent.closest(
          "script, style, code, pre, textarea, input, .xterm, .cm-editor, .monaco-editor, [contenteditable=true]",
        )
      )
        continue;
      const text = node.textContent.trim();
      if (!text || !looksLikeKey(text) || seen.has(text)) continue;
      if (!isShown(parent)) continue;
      seen.add(text);
      issues.push({
        category: "empty-or-broken",
        rule: "untranslated",
        ...describe(parent),
        name: text,
        detail: `shows the raw text "${text}", which looks like a missing translation`,
      });
    }
    for (const el of document.querySelectorAll(
      "[aria-label], [placeholder], [title]",
    )) {
      for (const attr of ["aria-label", "placeholder", "title"]) {
        const text = el.getAttribute(attr);
        if (!text || seen.has(text) || !looksLikeKey(text)) continue;
        if (!isShown(el)) continue;
        seen.add(text);
        issues.push({
          category: "empty-or-broken",
          rule: "untranslated",
          ...describe(el),
          name: text,
          detail: `${attr} is the raw text "${text}", which looks like a missing translation`,
        });
      }
    }
  }

  function floating(el) {
    if (el.closest(FLOATING)) return true;
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      const pos = getComputedStyle(p).position;
      if (pos === "fixed") return true;
    }
    return false;
  }

  function layoutRules(issues, opts) {
    const containers = document.querySelectorAll(
      "div, section, article, aside, main, form, fieldset, ul, nav, header, footer",
    );
    for (const el of containers) {
      const r = el.getBoundingClientRect();
      if (r.width < 160 || r.height < 64) continue;
      if (el.closest(FOREIGN) || floating(el)) continue;
      const cs = getComputedStyle(el);
      const radius = Math.max(
        parseFloat(cs.borderTopLeftRadius),
        parseFloat(cs.borderTopRightRadius),
        parseFloat(cs.borderBottomLeftRadius),
        parseFloat(cs.borderBottomRightRadius),
      );
      if (radius > 3 && hasBox(el) && isShown(el)) {
        issues.push({
          category: "layout-rules",
          rule: "rounded-container",
          ...describe(el),
          detail: `container has ${Math.round(radius)} px rounded corners; panels and cards are square`,
        });
      }
      if (visibleShadow(cs.boxShadow) && isShown(el)) {
        issues.push({
          category: "layout-rules",
          rule: "shadow",
          ...describe(el),
          detail: `container has a shadow (${cs.boxShadow.slice(0, 60)}); use borders, not shadows`,
        });
      }
    }
    for (const el of document.querySelectorAll(".animate-spin")) {
      if (
        el.closest(
          '[data-slot="loading-state"], button, [role=status], [role=progressbar]',
        )
      )
        continue;
      if (!isShown(el)) continue;
      issues.push({
        category: "layout-rules",
        rule: "raw-spinner",
        ...describe(el),
        detail: "a spinner on its own; use LoadingState",
      });
    }
    for (const el of document.querySelectorAll("select")) {
      if (!isShown(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      issues.push({
        category: "layout-rules",
        rule: "native-select",
        ...describe(el),
        detail: "a native select; use ToolbarSelect or SelectField",
      });
    }
    for (const el of document.querySelectorAll("button")) {
      const text = (el.textContent || "").trim();
      if (!/^(save|save changes|create|add)$/i.test(text)) continue;
      if (
        !rendered(el) ||
        el.closest(FLOATING) ||
        el.closest(
          "[role=toolbar], [data-slot=panel-toolbar], [data-slot=toolbar-band]",
        )
      )
        continue;
      for (
        let p = el.parentElement;
        p && p !== document.body;
        p = p.parentElement
      ) {
        const cs = getComputedStyle(p);
        if (
          /auto|scroll/.test(cs.overflowY) &&
          p.scrollHeight > p.clientHeight + 4
        ) {
          issues.push({
            category: "layout-rules",
            rule: "unpinned-save",
            ...describe(el),
            detail: `"${text}" scrolls with the form; pin it in a FormFooter`,
          });
          break;
        }
      }
    }
    if (opts.frame) {
      // Inside a plugin frame any modal is the plugin's own.
      for (const el of document.querySelectorAll(
        "[role=dialog], [role=alertdialog], [aria-modal=true]",
      )) {
        if (!isShown(el)) continue;
        issues.push({
          category: "layout-rules",
          rule: "modal-dialog",
          ...describe(el),
          detail:
            "the plugin opens its own modal dialog; use useConfirm, InlineView or PanePrompt",
        });
      }
      if (opts.view) {
        // Tile look: no card fill or inset around the page content.
        const pageBg = bgOf(document.body);
        for (const el of document.body.querySelectorAll(
          "div, section, main, article",
        )) {
          const r = el.getBoundingClientRect();
          if (r.width < vw() * 0.6 || r.height < 120) continue;
          if (el.closest(FOREIGN) || floating(el) || !isShown(el)) continue;
          // A terminal or editor keeps its own background.
          const widget = el.querySelector(FOREIGN);
          if (widget) {
            const wr = widget.getBoundingClientRect();
            if (wr.width * wr.height >= r.width * r.height * 0.6) continue;
          }
          const cs = getComputedStyle(el);
          if (isClear(cs.backgroundColor) || cs.backgroundColor === pageBg)
            continue;
          if (bgOf(el.parentElement) !== pageBg) continue;
          const inset = r.left >= 8 && vw() - r.right >= 8;
          issues.push({
            category: "layout-rules",
            rule: inset ? "inset-card" : "card-fill",
            ...describe(el),
            detail: `page content sits on ${cs.backgroundColor} instead of the page background ${pageBg}`,
          });
          break;
        }
      }
    }
  }

  globalThis.__uiLint = (opts = {}) => {
    const issues = [];
    const run = (label, fn) => {
      try {
        fn();
      } catch (error) {
        issues.push({
          category: "lint-error",
          rule: label,
          name: String(error).slice(0, 200),
          tag: "",
          role: "",
          path: "",
          rect: { x: 0, y: 0, w: 0, h: 0 },
          detail: String(error.stack || error).slice(0, 400),
        });
      }
    };
    const only = opts.only ? new Set(opts.only) : null;
    const want = (c) => !only || only.has(c);
    const list = controls(document);
    if (want("touching-or-overlapping"))
      run("touching", () => touching(list, issues));
    if (want("clipped")) run("clipped", () => clipped(issues, list));
    if (want("covered-target")) run("covered", () => covered(list, issues));
    if (want("tiny-target")) run("tiny", () => tiny(list, issues));
    if (want("empty-or-broken")) run("empty", () => emptyOrBroken(issues));
    if (want("layout-rules")) run("layout", () => layoutRules(issues, opts));
    return { issues, controls: list.length, viewport: { w: vw(), h: vh() } };
  };
  globalThis.__uiLintName = name;
  globalThis.__uiLintPath = cssPath;
  globalThis.__uiLintShown = isShown;
  globalThis.__uiLintUnder = (el) =>
    underOverlay(el, el.getBoundingClientRect());
  globalThis.__uiLintControls = () => controls(document);
})();
