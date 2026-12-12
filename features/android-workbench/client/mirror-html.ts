// Self-contained sandboxed HTML canvas surface for <HtmlFrame fill>.
// Decodes H.264 Annex-B streams via WebCodecs VideoDecoder (scrcpy-server) and PNG frames
// (ADB screencap fallback), forwarding pointer/wheel/keyboard interaction via postMessage.

export function buildMirrorStageHtml(bgHex: string, accentHex: string): string {
  const safeBg = /^#[0-9a-fA-F]{3,8}$/u.test(bgHex) ? bgHex : "#0e1014";
  const safeAccent = /^#[0-9a-fA-F]{3,8}$/u.test(accentHex) ? accentHex : "#3b82f6";

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; user-select: none; -webkit-user-select: none; }
  html, body {
    width: 100%; height: 100%; overflow: hidden;
    background: ${safeBg};
    display: flex; align-items: center; justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }
  #stage {
    position: relative; width: 100%; height: 100%;
    display: flex; align-items: center; justify-content: center;
    padding: 8px;
  }
  #screen {
    display: block; max-width: 100%; max-height: 100%;
    width: auto; height: auto;
    border-radius: 10px;
    box-shadow: 0 10px 30px rgba(0,0,0,0.45);
    background: #050608;
    cursor: pointer;
    touch-action: none;
    outline: none;
  }
  #screen:focus {
    box-shadow: 0 0 0 2px ${safeAccent}, 0 10px 30px rgba(0,0,0,0.45);
  }
  #placeholder {
    position: absolute; inset: 0;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 8px; color: rgba(255,255,255,0.65); font-size: 12px; pointer-events: none;
  }
  #ripple {
    position: fixed; width: 22px; height: 22px; margin-left: -11px; margin-top: -11px;
    border-radius: 50%; border: 2px solid ${safeAccent};
    background: rgba(59,130,246,0.22);
    pointer-events: none; opacity: 0; transform: scale(0.5);
    transition: opacity 0.22s ease, transform 0.22s ease;
  }
  #ripple.show { opacity: 1; transform: scale(1.2); }
</style>
</head>
<body>
  <div id="stage">
    <canvas id="screen" tabindex="0"></canvas>
    <div id="placeholder">等待设备画面…</div>
    <div id="ripple"></div>
  </div>
<script>
(function () {
  const canvas = document.getElementById("screen");
  const ctx = canvas.getContext("2d");
  const placeholder = document.getElementById("placeholder");
  const ripple = document.getElementById("ripple");

  let mode = "screencap";
  let devW = 1080;
  let devH = 1920;
  let decoder = null;
  let cachedConfigBytes = null;
  let waitingKeyFrame = true;
  let frameCount = 0;
  let lastFpsTick = performance.now();
  let lastMoveSent = 0;

  let pointerDown = false;
  let startPt = null;
  let lastPt = null;
  let downTime = 0;

  function post(msg) {
    window.parent.postMessage(msg, "*");
  }

  function b64ToUint8(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function showRipple(clientX, clientY) {
    ripple.style.left = clientX + "px";
    ripple.style.top = clientY + "px";
    ripple.classList.add("show");
    clearTimeout(ripple._t);
    ripple._t = setTimeout(() => ripple.classList.remove("show"), 180);
  }

  function resizeCanvas(w, h) {
    if (!w || !h) return;
    devW = w;
    devH = h;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }

  function tickFps() {
    frameCount += 1;
    const now = performance.now();
    if (now - lastFpsTick >= 1000) {
      const fps = Math.round((frameCount * 1000) / (now - lastFpsTick));
      frameCount = 0;
      lastFpsTick = now;
      post({ type: "stats", fps, width: devW, height: devH });
    }
  }

  function resetDecoder() {
    if (decoder) {
      try { decoder.close(); } catch (_) {}
      decoder = null;
    }
    waitingKeyFrame = true;
  }

  function configureDecoder(codecString) {
    if (typeof VideoDecoder === "undefined") {
      post({ type: "decoder-fallback", reason: "当前浏览器不支持 WebCodecs VideoDecoder" });
      return false;
    }
    resetDecoder();
    try {
      decoder = new VideoDecoder({
        output(frame) {
          placeholder.style.display = "none";
          resizeCanvas(frame.displayWidth || devW, frame.displayHeight || devH);
          ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
          frame.close();
          tickFps();
        },
        error(err) {
          post({ type: "decoder-fallback", reason: String(err && err.message || err) });
        }
      });
      decoder.configure({
        codec: codecString || "avc1.42E01E",
        optimizeForLatency: true,
        hardwareAcceleration: "prefer-hardware"
      });
      waitingKeyFrame = true;
      return true;
    } catch (err) {
      post({ type: "decoder-fallback", reason: String(err && err.message || err) });
      return false;
    }
  }

  function drawPngFrame(w, h, b64) {
    const bytes = b64ToUint8(b64);
    const blob = new Blob([bytes], { type: "image/png" });
    if (typeof createImageBitmap === "function") {
      createImageBitmap(blob).then((bmp) => {
        placeholder.style.display = "none";
        resizeCanvas(bmp.width || w, bmp.height || h);
        ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
        bmp.close();
        tickFps();
      }).catch(() => {});
      return;
    }
    const img = new Image();
    img.onload = () => {
      placeholder.style.display = "none";
      resizeCanvas(img.naturalWidth || w, img.naturalHeight || h);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      tickFps();
    };
    img.src = "data:image/png;base64," + b64;
  }

  function mapPoint(ev) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: 0, y: 0 };
    const nx = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
    return { x: Math.round(nx * devW), y: Math.round(ny * devH) };
  }

  canvas.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    canvas.focus();
    canvas.setPointerCapture(ev.pointerId);
    pointerDown = true;
    downTime = performance.now();
    const pt = mapPoint(ev);
    startPt = pt;
    lastPt = pt;
    showRipple(ev.clientX, ev.clientY);
    if (mode === "scrcpy") {
      post({ type: "input", event: { type: "touch", action: "down", x: pt.x, y: pt.y, width: devW, height: devH } });
    }
  });

  canvas.addEventListener("pointermove", (ev) => {
    if (!pointerDown) return;
    const pt = mapPoint(ev);
    lastPt = pt;
    if (mode === "scrcpy") {
      const now = performance.now();
      if (now - lastMoveSent >= 16) {
        lastMoveSent = now;
        post({ type: "input", event: { type: "touch", action: "move", x: pt.x, y: pt.y, width: devW, height: devH } });
      }
    }
  });

  function finishPointer(ev) {
    if (!pointerDown) return;
    pointerDown = false;
    const pt = mapPoint(ev);
    if (mode === "scrcpy") {
      post({ type: "input", event: { type: "touch", action: "up", x: pt.x, y: pt.y, width: devW, height: devH } });
    } else if (startPt) {
      const dist = Math.hypot(pt.x - startPt.x, pt.y - startPt.y);
      const dur = Math.max(80, Math.min(1500, Math.round(performance.now() - downTime)));
      if (dist < 14) {
        post({ type: "input", event: { type: "tap", x: pt.x, y: pt.y } });
      } else {
        post({ type: "input", event: { type: "swipe", x1: startPt.x, y1: startPt.y, x2: pt.x, y2: pt.y, durationMs: dur } });
      }
    }
    startPt = null;
    lastPt = null;
  }

  canvas.addEventListener("pointerup", finishPointer);
  canvas.addEventListener("pointercancel", finishPointer);

  canvas.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const pt = mapPoint(ev);
    const hScroll = Math.max(-16, Math.min(16, -ev.deltaX / 60));
    const vScroll = Math.max(-16, Math.min(16, -ev.deltaY / 60));
    post({
      type: "input",
      event: { type: "scroll", x: pt.x, y: pt.y, width: devW, height: devH, hScroll, vScroll }
    });
  }, { passive: false });

  const KEY_MAP = {
    Enter: 66,
    Backspace: 67,
    Delete: 112,
    Escape: 111,
    Tab: 61,
    ArrowUp: 19,
    ArrowDown: 20,
    ArrowLeft: 21,
    ArrowRight: 22,
  };

  canvas.addEventListener("keydown", (ev) => {
    if (ev.metaKey || ev.ctrlKey) return;
    if (KEY_MAP[ev.key] !== undefined) {
      ev.preventDefault();
      post({ type: "input", event: { type: "key", action: "press", keycode: KEY_MAP[ev.key], metaState: 0 } });
      return;
    }
    if (ev.key.length === 1) {
      ev.preventDefault();
      post({ type: "input", event: { type: "text", text: ev.key } });
    }
  });

  window.addEventListener("message", (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "meta") {
      if (msg.engine) mode = msg.engine;
      if (msg.width && msg.height) resizeCanvas(msg.width, msg.height);
      if (msg.message) placeholder.textContent = msg.message;
      return;
    }
    if (msg.type === "h264-config") {
      mode = "scrcpy";
      if (msg.width && msg.height) resizeCanvas(msg.width, msg.height);
      cachedConfigBytes = b64ToUint8(msg.base64);
      configureDecoder(msg.codecString);
      return;
    }
    if (msg.type === "h264-data") {
      if (!decoder || decoder.state === "closed") return;
      if (waitingKeyFrame && !msg.keyFrame) return;
      let raw = b64ToUint8(msg.base64);
      if (msg.keyFrame && cachedConfigBytes) {
        const merged = new Uint8Array(cachedConfigBytes.length + raw.length);
        merged.set(cachedConfigBytes, 0);
        merged.set(raw, cachedConfigBytes.length);
        raw = merged;
        waitingKeyFrame = false;
      }
      try {
        decoder.decode(new EncodedVideoChunk({
          type: msg.keyFrame ? "key" : "delta",
          timestamp: (msg.ptsMs || 0) * 1000,
          data: raw,
        }));
      } catch (err) {
        post({ type: "decoder-fallback", reason: String(err && err.message || err) });
      }
      return;
    }
    if (msg.type === "png-frame") {
      mode = "screencap";
      drawPngFrame(msg.width, msg.height, msg.base64);
      return;
    }
    if (msg.type === "clear") {
      resetDecoder();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      placeholder.textContent = msg.message || "未开始投屏";
      placeholder.style.display = "flex";
    }
  });

  post({ type: "ready" });
})();
</script>
</body>
</html>`;
}
