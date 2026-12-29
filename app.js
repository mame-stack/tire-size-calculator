'use strict';

// ==================================================
// 定数・初期設定
// ==================================================
const WIDTH_OPTIONS  = range(145, 335, 10); // 145〜335mm（10刻み）
const ASPECT_OPTIONS = range(25, 85, 5);    // 25〜85%（5刻み）
const RIM_OPTIONS    = range(12, 23, 1);    // 12〜23インチ（1刻み）

// メーター早見表で表示する基準速度（km/h）
const TARGET_SPEEDS = [40, 60, 80, 100];

// 基準速度入力の許容範囲
const MIN_BASE_SPEED = 1;
const MAX_BASE_SPEED = 300;

// デフォルトサイズ・デフォルト基準速度
const DEFAULT_STD = { width: 215, aspect: 45, rim: 17 };
const DEFAULT_NEW = { width: 245, aspect: 40, rim: 18 };
const DEFAULT_BASE_SPEED = 100;

// URLパラメータ名
const URL_PARAMS = {
  stdWidth:  'sw',
  stdAspect: 'sa',
  stdRim:    'sr',
  newWidth:  'nw',
  newAspect: 'na',
  newRim:    'nr',
  baseSpeed: 'spd',
};

let copyStatusTimer = null;

// ==================================================
// ユーティリティ関数
// ==================================================
function range(start, end, step) {
  const arr = [];
  for (let i = start; i <= end; i += step) {
    arr.push(i);
  }
  return arr;
}

function formatSigned(value, digits = 1) {
  const rounded = Number(value.toFixed(digits));
  if (rounded > 0) return `+${rounded.toFixed(digits)}`;
  return rounded.toFixed(digits);
}

function populateSelect(selectEl, values, defaultValue) {
  values.forEach((val) => {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = val;
    if (val === defaultValue) opt.selected = true;
    selectEl.appendChild(opt);
  });
}

/**
 * 値が選択肢配列に含まれているかを検証し、不正ならフォールバック値を返す
 */
function sanitizeOption(rawValue, allowedValues, fallback) {
  if (rawValue === null || rawValue === '') return fallback;
  const num = Number(rawValue);
  if (!Number.isFinite(num) || !allowedValues.includes(num)) return fallback;
  return num;
}

/**
 * 基準速度を検証する（1〜300の整数のみ許可）
 */
function validateBaseSpeed(rawValue) {
  const trimmed = String(rawValue ?? '').trim();
  if (trimmed === '') {
    return {
      valid: false,
      value: null,
      message: `基準速度は ${MIN_BASE_SPEED}〜${MAX_BASE_SPEED} の整数で入力してください。`,
    };
  }

  // 小数・指数表記・記号混入を整数チェックで弾く
  if (!/^-?\d+$/.test(trimmed)) {
    return {
      valid: false,
      value: null,
      message: `基準速度は整数（${MIN_BASE_SPEED}〜${MAX_BASE_SPEED}）で入力してください。小数は使用できません。`,
    };
  }

  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < MIN_BASE_SPEED || num > MAX_BASE_SPEED) {
    return {
      valid: false,
      value: null,
      message: `基準速度は ${MIN_BASE_SPEED}〜${MAX_BASE_SPEED} km/h の範囲で入力してください。`,
    };
  }

  return { valid: true, value: num, message: '' };
}

// ==================================================
// 計算ロジック関数（既存ロジックを再利用・拡張）
// ==================================================
function calcSidewallHeight(width, aspect) {
  return width * aspect / 100;
}

function calcRimDiameterMm(rim) {
  return rim * 25.4;
}

function calcTireDiameter(width, aspect, rim) {
  return calcRimDiameterMm(rim) + 2 * calcSidewallHeight(width, aspect);
}

function calcTireCircumference(diameterMm) {
  return diameterMm * Math.PI;
}

function calculateComparison(std, next) {
  const stdSidewall = calcSidewallHeight(std.width, std.aspect);
  const newSidewall = calcSidewallHeight(next.width, next.aspect);
  const stdRimMm = calcRimDiameterMm(std.rim);
  const newRimMm = calcRimDiameterMm(next.rim);

  const stdDiameter = calcTireDiameter(std.width, std.aspect, std.rim);
  const newDiameter = calcTireDiameter(next.width, next.aspect, next.rim);
  const diameterDiff = newDiameter - stdDiameter;
  const heightDiff = diameterDiff / 2;

  const stdCircumference = calcTireCircumference(stdDiameter);
  const newCircumference = calcTireCircumference(newDiameter);
  const circumferenceDiff = newCircumference - stdCircumference;
  const circumferenceRate = (circumferenceDiff / stdCircumference) * 100;

  const errorRate = (diameterDiff / stdDiameter) * 100;
  const speedRatio = newDiameter / stdDiameter;

  return {
    stdSidewall,
    newSidewall,
    sidewallDiff: newSidewall - stdSidewall,
    stdRimMm,
    newRimMm,
    rimMmDiff: newRimMm - stdRimMm,
    stdDiameter,
    newDiameter,
    diameterDiff,
    heightDiff,
    stdCircumference,
    newCircumference,
    circumferenceDiff,
    circumferenceRate,
    errorRate,
    speedRatio,
  };
}

/**
 * 誤差率に応じた注意バッジ情報を返す
 * 浮動小数点演算誤差を防ぐため、外径を100倍した整数値（0.01mm単位）で厳密に比較する
 * - 外径(×100) = R * 2540 + 2 * W * A
 * - |誤差率| <= 1.5% ⇔ |変更後 - 純正| * 1000 <= 純正 * 15
 * - |誤差率| <= 3.0% ⇔ |変更後 - 純正| * 1000 <= 純正 * 30
 */
function getStatusBadgeInfo(std, next) {
  const stdD100 = std.rim * 2540 + 2 * std.width * std.aspect;
  const newD100 = next.rim * 2540 + 2 * next.width * next.aspect;
  const absDiffTimes1000 = Math.abs(newD100 - stdD100) * 1000;

  if (absDiffTimes1000 <= stdD100 * 15) {
    return { text: '適正範囲の目安（±1.5%以内）', className: 'badge-ok' };
  }
  if (absDiffTimes1000 <= stdD100 * 30) {
    return { text: 'やや注意（±3.0%以内）', className: 'badge-warn' };
  }
  return { text: '誤差大・要注意（±3.0%超）', className: 'badge-danger' };
}

// ==================================================
// SVG図解描画
// ==================================================
function renderTireSvg(res) {
  const svg = document.getElementById('tire-svg');
  const cx = 180;
  const cy = 160;
  const maxOuterPx = 104;
  const maxDiameterMm = Math.max(res.stdDiameter, res.newDiameter);
  const scale = maxOuterPx / (maxDiameterMm / 2);

  const stdOuterR = (res.stdDiameter / 2) * scale;
  const newOuterR = (res.newDiameter / 2) * scale;
  const stdRimR = (res.stdRimMm / 2) * scale;
  const newRimR = (res.newRimMm / 2) * scale;

  const isSameOuter = Math.abs(res.diameterDiff) < 0.05;
  const isSameRim = Math.abs(res.rimMmDiff) < 0.05;

  // 同径時は色だけでなく「線種（青＝実線／緑＝破線）」と「太さ」を変えて重なりを判別
  const stdOuterDash = isSameOuter ? '' : 'stroke-dasharray="7 4"';
  const stdOuterWidth = isSameOuter ? '4.5' : '2.5';
  const newOuterDash = isSameOuter ? 'stroke-dasharray="8 8"' : '';
  const newOuterWidth = isSameOuter ? '2.5' : '2.5';

  const stdRimDash = isSameRim ? '' : 'stroke-dasharray="4 3"';
  const newRimDash = isSameRim ? 'stroke-dasharray="6 6"' : '';

  const diffLabel = isSameOuter
      ? '外径差 ±0.0 mm（同径）'
      : `外径差 ${formatSigned(res.diameterDiff, 1)} mm`;
  const heightLabel = isSameOuter
      ? '車高 ±0.0 mm'
      : `車高 ${formatSigned(res.heightDiff, 1)} mm`;

  svg.innerHTML = `
    <!-- 中心線 -->
    <line x1="36" y1="${cy}" x2="324" y2="${cy}" stroke="#2e3442" stroke-width="1" stroke-dasharray="4 4" />
    <line x1="${cx}" y1="42" x2="${cx}" y2="274" stroke="#2e3442" stroke-width="1" stroke-dasharray="4 4" />

    <!-- 純正タイヤ（青） -->
    <circle cx="${cx}" cy="${cy}" r="${stdOuterR.toFixed(1)}" fill="rgba(96, 165, 250, 0.08)" stroke="#60a5fa" stroke-width="${stdOuterWidth}" ${stdOuterDash} />
    <circle cx="${cx}" cy="${cy}" r="${stdRimR.toFixed(1)}" fill="none" stroke="#60a5fa" stroke-width="1.8" ${stdRimDash} opacity="0.9" />

    <!-- 変更後タイヤ（緑） -->
    <circle cx="${cx}" cy="${cy}" r="${newOuterR.toFixed(1)}" fill="rgba(52, 211, 153, 0.08)" stroke="#34d399" stroke-width="${newOuterWidth}" ${newOuterDash} />
    <circle cx="${cx}" cy="${cy}" r="${newRimR.toFixed(1)}" fill="none" stroke="#34d399" stroke-width="1.8" ${newRimDash} opacity="0.95" />

    <!-- 中心ハブ -->
    <circle cx="${cx}" cy="${cy}" r="4" fill="#f3f4f6" />

    <!-- 上部ラベル（363px幅でも読みやすいサイズ＆2色分け） -->
    <text x="${cx}" y="24" text-anchor="middle" font-size="14" font-weight="600">
      <tspan fill="#60a5fa">純正 ${res.stdDiameter.toFixed(1)}mm</tspan>
      <tspan fill="#9ca3af"> / </tspan>
      <tspan fill="#34d399">変更後 ${res.newDiameter.toFixed(1)}mm</tspan>
    </text>

    <!-- 下部ラベル（同径時は線種の注記を添える） -->
    <text x="${cx}" y="294" text-anchor="middle" fill="#f3f4f6" font-size="14" font-weight="600">
      ${diffLabel} / ${heightLabel}
    </text>
    ${isSameOuter ? `<text x="${cx}" y="311" text-anchor="middle" fill="#9ca3af" font-size="11.5">※同径のため青=実線、緑=破線で重ね表示</text>` : ''}
  `;
}

// ==================================================
// URLパラメータ保存・復元・コピー
// ==================================================
function buildShareUrl(std, next, baseSpeed) {
  const url = new URL(window.location.href);
  const params = new URLSearchParams();
  params.set(URL_PARAMS.stdWidth,  std.width);
  params.set(URL_PARAMS.stdAspect, std.aspect);
  params.set(URL_PARAMS.stdRim,    std.rim);
  params.set(URL_PARAMS.newWidth,  next.width);
  params.set(URL_PARAMS.newAspect, next.aspect);
  params.set(URL_PARAMS.newRim,    next.rim);
  params.set(URL_PARAMS.baseSpeed, baseSpeed);
  url.search = params.toString();
  return url.toString();
}

function loadStateFromUrl() {
  const params = new URLSearchParams(window.location.search);

  const std = {
    width:  sanitizeOption(params.get(URL_PARAMS.stdWidth),  WIDTH_OPTIONS,  DEFAULT_STD.width),
    aspect: sanitizeOption(params.get(URL_PARAMS.stdAspect), ASPECT_OPTIONS, DEFAULT_STD.aspect),
    rim:    sanitizeOption(params.get(URL_PARAMS.stdRim),    RIM_OPTIONS,    DEFAULT_STD.rim),
  };

  const next = {
    width:  sanitizeOption(params.get(URL_PARAMS.newWidth),  WIDTH_OPTIONS,  DEFAULT_NEW.width),
    aspect: sanitizeOption(params.get(URL_PARAMS.newAspect), ASPECT_OPTIONS, DEFAULT_NEW.aspect),
    rim:    sanitizeOption(params.get(URL_PARAMS.newRim),    RIM_OPTIONS,    DEFAULT_NEW.rim),
  };

  const speedParam = params.get(URL_PARAMS.baseSpeed);
  const speedCheck = speedParam !== null ? validateBaseSpeed(speedParam) : { valid: true, value: DEFAULT_BASE_SPEED };
  const baseSpeed = speedCheck.valid ? speedCheck.value : DEFAULT_BASE_SPEED;

  return { std, next, baseSpeed };
}

function syncUrlWithState(std, next, baseSpeed) {
  const newUrl = buildShareUrl(std, next, baseSpeed);
  try {
    window.history.replaceState(null, '', newUrl);
  } catch {
    // file:// 環境など履歴更新が制限される環境では無視
  }
}

function showCopyStatus(message, isError = false) {
  const statusEl = document.getElementById('copy-status');
  statusEl.textContent = message;
  statusEl.classList.toggle('is-error', isError);

  if (copyStatusTimer) clearTimeout(copyStatusTimer);
  copyStatusTimer = setTimeout(() => {
    statusEl.textContent = '';
    statusEl.classList.remove('is-error');
  }, 2500);
}

async function copyShareUrl() {
  const speedInput = document.getElementById('base-speed');
  const speedCheck = validateBaseSpeed(speedInput.value);

  // エラー中はURLコピーを禁止
  if (!speedCheck.valid) {
    showCopyStatus('入力エラーを解消してからコピーしてください', true);
    return;
  }

  const std = getSelectedSize('std');
  const next = getSelectedSize('new');
  const shareUrl = buildShareUrl(std, next, speedCheck.value);

  // 履歴が更新できる環境ではアドレスバーも最新に同期
  syncUrlWithState(std, next, speedCheck.value);

  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(shareUrl);
    } else {
      const tempInput = document.createElement('input');
      tempInput.value = shareUrl;
      tempInput.setAttribute('readonly', '');
      tempInput.style.position = 'absolute';
      tempInput.style.left = '-9999px';
      document.body.appendChild(tempInput);
      tempInput.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(tempInput);
      if (!copied) {
        throw new Error('execCommand copy returned false');
      }
    }
    showCopyStatus('コピーしました');
  } catch {
    showCopyStatus('コピーに失敗しました', true);
  }
}

// ==================================================
// DOM操作・描画関数
// ==================================================
function getSelectedSize(prefix) {
  return {
    width:  Number(document.getElementById(`${prefix}-width`).value),
    aspect: Number(document.getElementById(`${prefix}-aspect`).value),
    rim:    Number(document.getElementById(`${prefix}-rim`).value),
  };
}

function updateUI() {
  const std = getSelectedSize('std');
  const next = getSelectedSize('new');

  // 基準速度の妥当性チェック
  const speedInput = document.getElementById('base-speed');
  const errorEl = document.getElementById('validation-error');
  const copyBtn = document.getElementById('copy-url-btn');
  const speedCheck = validateBaseSpeed(speedInput.value);

  if (!speedCheck.valid) {
    speedInput.classList.add('is-invalid');
    errorEl.textContent = speedCheck.message;
    errorEl.hidden = false;
    copyBtn.disabled = true;
  } else {
    speedInput.classList.remove('is-invalid');
    errorEl.textContent = '';
    errorEl.hidden = true;
    copyBtn.disabled = false;
  }

  // サイズ表記プレビュー更新
  document.getElementById('std-preview').textContent = `${std.width}/${std.aspect}R${std.rim}`;
  document.getElementById('new-preview').textContent = `${next.width}/${next.aspect}R${next.rim}`;

  // 計算実行（タイヤ寸法はサイズから算出）
  const res = calculateComparison(std, next);

  // サマリー表示更新
  document.getElementById('res-std-diameter').textContent = res.stdDiameter.toFixed(1);
  document.getElementById('res-new-diameter').textContent = res.newDiameter.toFixed(1);

  document.getElementById('res-diff').innerHTML =
      `${formatSigned(res.diameterDiff, 1)}<small>mm</small>`;

  // 変更後（単位と補足文を分離し、モバイルで不自然な途中改行を防止）
  let heightText = '±0.0<small>mm</small><span class="height-dir">（変化なし）</span>';
  if (res.heightDiff > 0.04) {
    heightText = `+${res.heightDiff.toFixed(1)}<small>mm</small><span class="height-dir">（アップ）</span>`;
  } else if (res.heightDiff < -0.04) {
    heightText = `${res.heightDiff.toFixed(1)}<small>mm</small><span class="height-dir">（ダウン）</span>`;
  }
  document.getElementById('res-height-diff').innerHTML = heightText;

  document.getElementById('res-circ-diff').innerHTML =
      `${formatSigned(res.circumferenceDiff, 1)}<small>mm</small>`;
  document.getElementById('res-circ-rate').innerHTML =
      `${formatSigned(res.circumferenceRate, 2)}<small>%</small>`;

  // 誤差率と補足メッセージ
  document.getElementById('res-error-rate').innerHTML =
      `${formatSigned(res.errorRate, 2)}<small>%</small>`;

  const noteEl = document.getElementById('res-error-note');
  if (Math.abs(res.errorRate) < 0.01) {
    noteEl.textContent = '純正とほぼ同じ外径のため、メーター誤差はありません。';
  } else if (res.errorRate > 0) {
    noteEl.textContent = 'メーター表示より実際の速度が速くなります（スピード超過に注意）。';
  } else {
    noteEl.textContent = 'メーター表示より実際の速度が遅くなります。';
  }

  // 寸法詳細テーブル更新
  document.getElementById('det-std-sidewall').textContent = `${res.stdSidewall.toFixed(1)} mm`;
  document.getElementById('det-new-sidewall').textContent = `${res.newSidewall.toFixed(1)} mm`;
  document.getElementById('det-diff-sidewall').textContent = `${formatSigned(res.sidewallDiff, 1)} mm`;

  document.getElementById('det-std-rim-mm').textContent = `${res.stdRimMm.toFixed(1)} mm`;
  document.getElementById('det-new-rim-mm').textContent = `${res.newRimMm.toFixed(1)} mm`;
  document.getElementById('det-diff-rim-mm').textContent = `${formatSigned(res.rimMmDiff, 1)} mm`;

  document.getElementById('det-std-circ').textContent = `${res.stdCircumference.toFixed(1)} mm`;
  document.getElementById('det-new-circ').textContent = `${res.newCircumference.toFixed(1)} mm`;
  document.getElementById('det-diff-circ').textContent = `${formatSigned(res.circumferenceDiff, 1)} mm`;

  // 注意バッジ更新
  const badgeEl = document.getElementById('status-badge');
  const badgeInfo = getStatusBadgeInfo(std, next);
  badgeEl.textContent = badgeInfo.text;
  badgeEl.className = `badge ${badgeInfo.className}`;

  // SVG図解更新
  renderTireSvg(res);

  // 速度関連の結果は基準速度が有効な場合のみ表示（古い値や100km/h結果を残さない）
  const baseSpeedNoteEl = document.getElementById('res-base-speed-note');
  const tbody = document.getElementById('speed-table-body');

  if (!speedCheck.valid) {
    baseSpeedNoteEl.textContent = '基準速度が無効なため、実速度の目安は表示していません。';
    tbody.innerHTML = `
      <tr>
        <td colspan="3" class="table-empty">有効な基準速度（1〜300の整数）を入力すると実速度を表示します。</td>
      </tr>
    `;
    return;
  }

  const baseSpeed = speedCheck.value;
  const actualAtBase = baseSpeed * res.speedRatio;
  const diffAtBase = actualAtBase - baseSpeed;
  baseSpeedNoteEl.textContent =
      `基準速度 ${baseSpeed} km/h 表示時：実速度の目安 ${actualAtBase.toFixed(1)} km/h（差 ${formatSigned(diffAtBase, 1)} km/h）`;

  tbody.innerHTML = TARGET_SPEEDS.map((indicated) => {
    const actual = indicated * res.speedRatio;
    const diff = actual - indicated;
    return `
      <tr>
        <td>${indicated} km/h</td>
        <td>${actual.toFixed(1)} km/h</td>
        <td>${formatSigned(diff, 1)} km/h</td>
      </tr>
    `;
  }).join('');

  // 有効な状態のみURLパラメータへ同期
  syncUrlWithState(std, next, baseSpeed);
}

// ==================================================
// 初期化処理
// ==================================================
function init() {
  const initialState = loadStateFromUrl();

  populateSelect(document.getElementById('std-width'),  WIDTH_OPTIONS,  initialState.std.width);
  populateSelect(document.getElementById('std-aspect'), ASPECT_OPTIONS, initialState.std.aspect);
  populateSelect(document.getElementById('std-rim'),    RIM_OPTIONS,    initialState.std.rim);

  populateSelect(document.getElementById('new-width'),  WIDTH_OPTIONS,  initialState.next.width);
  populateSelect(document.getElementById('new-aspect'), ASPECT_OPTIONS, initialState.next.aspect);
  populateSelect(document.getElementById('new-rim'),    RIM_OPTIONS,    initialState.next.rim);

  document.getElementById('base-speed').value = initialState.baseSpeed;

  document.querySelectorAll('select').forEach((sel) => {
    sel.addEventListener('change', updateUI);
  });
  document.getElementById('base-speed').addEventListener('input', updateUI);
  document.getElementById('copy-url-btn').addEventListener('click', copyShareUrl);

  updateUI();
}

document.addEventListener('DOMContentLoaded', init);