const DEG2RAD = Math.PI / 180;

/**
 * Draws a Forza Horizon 5 style circular tachometer / speedometer onto a 2D canvas.
 */
export function drawForzaSpeedometer(canvas, telemetry, nitroActive = false) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const r = Math.min(w, h) * 0.45;

  ctx.clearRect(0, 0, w, h);

  // Translucent dark dial backdrop
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r + 5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(10, 14, 20, 0.72)';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.stroke();

  const startAng = 142 * DEG2RAD;
  const sweepAng = 256 * DEG2RAD;
  const redlineStart = 0.80; // 6.4 / 8.0 x1000 RPM
  const rpm = Math.max(0, Math.min(1, telemetry.rpm || 0));

  // Background track arc
  ctx.beginPath();
  ctx.arc(cx, cy, r - 6, startAng, startAng + sweepAng);
  ctx.lineWidth = 7;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.stroke();

  // Redline zone base arc
  ctx.beginPath();
  ctx.arc(cx, cy, r - 6, startAng + sweepAng * redlineStart, startAng + sweepAng);
  ctx.lineWidth = 7;
  ctx.strokeStyle = 'rgba(255, 42, 74, 0.42)';
  ctx.stroke();

  // Active RPM swept fill arc
  if (rpm > 0.01) {
    const endAng = startAng + sweepAng * rpm;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 6, startAng, endAng);
    ctx.lineWidth = 7;
    ctx.strokeStyle = telemetry.isRedline
      ? '#ff2a4a'
      : (nitroActive ? '#00e5ff' : '#ffffff');
    ctx.stroke();
  }

  // Major & minor RPM ticks (0..8)
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    const ang = startAng + sweepAng * t;
    const isMajor = i % 2 === 0;
    const isRed = t >= redlineStart;
    const inner = r - (isMajor ? 18 : 13);
    const outer = r - 3;

    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * inner, cy + Math.sin(ang) * inner);
    ctx.lineTo(cx + Math.cos(ang) * outer, cy + Math.sin(ang) * outer);
    ctx.lineWidth = isMajor ? 2.4 : 1.2;
    ctx.strokeStyle = isRed ? '#ff3b5c' : (isMajor ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.45)');
    ctx.stroke();

    if (isMajor) {
      const labelR = r - 28;
      const lx = cx + Math.cos(ang) * labelR;
      const ly = cy + Math.sin(ang) * labelR;
      ctx.fillStyle = isRed ? '#ff4d6d' : 'rgba(235, 242, 248, 0.88)';
      ctx.font = `700 ${Math.round(r * 0.14)}px "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i / 2), lx, ly);
    }
  }

  // Sleek Forza needle
  const needleAng = startAng + sweepAng * rpm;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(needleAng);
  ctx.beginPath();
  ctx.moveTo(r * 0.34, -1.6);
  ctx.lineTo(r - 4, 0);
  ctx.lineTo(r * 0.34, 1.6);
  ctx.closePath();
  ctx.fillStyle = telemetry.isRedline ? '#ff2a4a' : '#ff5252';
  ctx.fill();
  ctx.restore();

  // Digital Speed readout (KM/H)
  ctx.fillStyle = '#ffffff';
  ctx.font = `italic 900 ${Math.round(r * 0.44)}px "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(telemetry.speedKmh || 0), cx, cy - r * 0.08);

  ctx.fillStyle = 'rgba(207, 216, 220, 0.85)';
  ctx.font = `700 ${Math.round(r * 0.13)}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillText('KM/H', cx, cy + r * 0.21);

  // Circular Gear indicator pill at bottom center
  const gearY = cy + r * 0.56;
  const gearR = r * 0.20;
  ctx.beginPath();
  ctx.arc(cx, gearY, gearR, 0, Math.PI * 2);
  ctx.fillStyle = telemetry.isRedline ? 'rgba(255, 42, 74, 0.28)' : 'rgba(255, 255, 255, 0.12)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = telemetry.isRedline ? '#ff2a4a' : 'rgba(255, 255, 255, 0.55)';
  ctx.stroke();

  ctx.fillStyle = telemetry.isRedline ? '#ff8093' : '#ffffff';
  ctx.font = `900 ${Math.round(r * 0.22)}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillText(telemetry.gear || 'N', cx, gearY + 1);

  // Micro N2O / 4WD badges tucked cleanly beside KM/H inside the inner ring
  ctx.font = `800 ${Math.round(r * 0.10)}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillStyle = nitroActive ? '#00e5ff' : 'rgba(255,255,255,0.34)';
  ctx.fillText('N2O', cx - r * 0.34, cy + r * 0.21);
  ctx.fillStyle = 'rgba(255, 213, 79, 0.78)';
  ctx.fillText('4WD', cx + r * 0.34, cy + r * 0.21);

  ctx.restore();
}

/**
 * Draws a Forza Horizon 5 style heading-up circular GPS minimap onto a 2D canvas.
 */
export function drawForzaMinimap(canvas, minimapData) {
  if (!canvas || !minimapData) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  const cx = w * 0.5;
  const cy = h * 0.58;
  const r = Math.min(w, h) * 0.46;

  ctx.clearRect(0, 0, w, h);

  ctx.save();
  // Outer circular radar clip
  ctx.beginPath();
  ctx.arc(w * 0.5, h * 0.5, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(13, 19, 27, 0.78)';
  ctx.fill();
  ctx.clip();

  // Subtle concentric distance rings
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  for (const ringScale of [0.38, 0.72]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r * ringScale, 0, Math.PI * 2);
    ctx.stroke();
  }

  const mapScale = r * 0.92;
  const pts = minimapData.roadPoints || [];
  if (pts.length >= 2) {
    // Dark road casing
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const px = cx + pts[i].x * mapScale;
      const py = cy + pts[i].y * mapScale;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(10, r * 0.22);
    ctx.strokeStyle = 'rgba(42, 52, 64, 0.95)';
    ctx.stroke();

    // Inner bright GPS path (Forza Horizon style light off-white/slate road strip)
    ctx.lineWidth = Math.max(6, r * 0.13);
    ctx.strokeStyle = '#cfd8dc';
    ctx.stroke();
  }

  // Fuel pickups on route
  const fuels = minimapData.fuelDots || [];
  for (let i = 0; i < fuels.length; i++) {
    const fx = cx + fuels[i].x * mapScale;
    const fy = cy + fuels[i].y * mapScale;
    ctx.fillStyle = '#00e5ff';
    ctx.beginPath();
    ctx.moveTo(fx, fy - 5);
    ctx.lineTo(fx + 4.5, fy);
    ctx.lineTo(fx, fy + 5);
    ctx.lineTo(fx - 4.5, fy);
    ctx.closePath();
    ctx.fill();
  }

  // AI Rival dots
  const rivals = minimapData.rivalDots || [];
  for (let i = 0; i < rivals.length; i++) {
    const rv = rivals[i];
    const rx = cx + rv.x * mapScale;
    const ry = cy + rv.y * mapScale;
    ctx.beginPath();
    ctx.arc(rx, ry, 4.8, 0, Math.PI * 2);
    ctx.fillStyle = rv.color || '#ff5252';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }

  // Player directional arrow (Forza white/gold arrow)
  ctx.beginPath();
  ctx.moveTo(cx, cy - 9);
  ctx.lineTo(cx + 6.5, cy + 6.5);
  ctx.lineTo(cx, cy + 3);
  ctx.lineTo(cx - 6.5, cy + 6.5);
  ctx.closePath();
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = '#111827';
  ctx.stroke();

  ctx.restore();

  // Outer crisp border ring + N compass pip
  ctx.beginPath();
  ctx.arc(w * 0.5, h * 0.5, r, 0, Math.PI * 2);
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
  ctx.stroke();
}
