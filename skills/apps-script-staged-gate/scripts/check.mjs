#!/usr/bin/env node
// 배포 전에 Code.gs 설정을 점검하고, 샘플 결과 파일이 시트에 어떻게 나뉘어 들어갈지 미리 본다.
//
//   node check.mjs <Code.gs>                         설정 점검만
//   node check.mjs <Code.gs> <stepKey> <sample.md>   + 샘플 파일 파싱·업로드 검사 결과 출력
//
// Apps Script 서비스(SpreadsheetApp 등)는 호출하지 않는 함수만 쓰므로 Node에서 그대로 돌아간다.
import { readFileSync } from 'node:fs';

const [, , codePath, stepKey, samplePath] = process.argv;
if (!codePath) {
  console.error('사용법: node check.mjs <Code.gs> [stepKey sample.md]');
  process.exit(2);
}

const src = readFileSync(codePath, 'utf8');
let api;
try {
  api = new Function(src + '\nreturn { CONFIG, STEPS, parseResult_, flatten_, checkUpload_, cleanText_ };')();
} catch (e) {
  console.error('❌ Code.gs 문법 오류:', e.message);
  process.exit(1);
}
const { CONFIG, STEPS } = api;
const errors = [];
const warns = [];

if (!Array.isArray(STEPS) || STEPS.length < 1) errors.push('STEPS가 비어 있어요.');
if (!String(CONFIG.PARENT_FOLDER_ID || '').trim()) errors.push('CONFIG.PARENT_FOLDER_ID가 비어 있어요. 산출물은 이 상위 폴더 아래 날짜 폴더에 모여요.');
if (/^\d{4}-?\d{2}-?\d{2}/.test(CONFIG.ROOT_FOLDER_NAME || '')) warns.push('ROOT_FOLDER_NAME에 날짜를 넣지 마세요. setup()이 앞에 YYYY-MM-DD_를 붙여요.');
const seen = (arr, label) => {
  const dup = arr.filter((v, i) => arr.indexOf(v) !== i);
  if (dup.length) errors.push(`${label} 중복: ${[...new Set(dup)].join(', ')}`);
};
seen(STEPS.map(s => s.key), 'key');
seen(STEPS.map(s => s.short), 'short');
seen(STEPS.filter(s => s.upload).map(s => s.sheet), 'sheet');
STEPS.forEach(s => {
  if (!/^[A-Za-z][\w-]*$/.test(s.key || '')) errors.push(`key "${s.key}"는 영문으로 시작하는 영문·숫자여야 해요.`);
  if (s.kind !== 'handoff' && !s.file) errors.push(`${s.key}: file(배포 파일 이름 앞부분)이 없어요.`);
  if (!s.title) errors.push(`${s.key}: title이 없어요.`);
  if (s.sheet && s.sheet.length > 100) errors.push(`${s.key}: 시트 이름이 너무 길어요.`);
  if (/[\[\]*?:\/\\]/.test(s.sheet || '')) errors.push(`${s.key}: 시트 이름에 [ ] * ? : / \\ 를 쓸 수 없어요.`);
});
STEPS.forEach((s, i) => {
  if (i < STEPS.length - 1 && !s.upload && s.kind !== 'handoff') errors.push(`${s.key}: 마지막이 아닌 단계는 upload: true 이거나 kind: 'handoff' 여야 다음 단계가 열려요.`);
});

// 접속 기간
const A = CONFIG.ACCESS || {};
const tz = v => !v || /([+-]\d{2}:?\d{2}|Z)$/.test(v);
['OPEN_AT', 'CLOSE_AT'].forEach(k => {
  if (A[k] && isNaN(new Date(A[k]).getTime())) errors.push(`ACCESS.${k} 날짜 형식이 틀렸어요: ${A[k]} (예: 2026-01-15T09:00:00+09:00)`);
  else if (!tz(A[k])) warns.push(`ACCESS.${k}에 시간대(+09:00 등)가 없어요. 서버 시간대로 읽혀 몇 시간 어긋날 수 있어요.`);
});
if (A.OPEN_AT && A.CLOSE_AT && new Date(A.OPEN_AT) >= new Date(A.CLOSE_AT)) errors.push('ACCESS.OPEN_AT이 CLOSE_AT보다 늦어요.');
if (A.OPEN_AT && !A.PREVIEW_KEY) warns.push('ACCESS.OPEN_AT이 있는데 PREVIEW_KEY가 비어 있어요. 열리기 전에는 강사도 화면을 못 봐요.');

// 외부 도구 단계
const hand = STEPS.filter(s => s.kind === 'handoff');
const H = CONFIG.HANDOFF || {};
if (/SECRET/i.test(JSON.stringify(Object.keys(H)))) errors.push('CONFIG.HANDOFF에 비밀키를 넣지 마세요. setupHandoffSecret()으로 스크립트 속성에 만들어요.');
if (/(secret|비밀키)\s*[:=]\s*['"][^'"\s]{16,}['"]/i.test(src)) errors.push('Code.gs에 비밀키처럼 보이는 값이 있어요. 코드에 비밀키를 쓰지 마세요.');
hand.forEach(s => {
  if (!(s.url || H.URL)) errors.push(`${s.key}: 외부 도구 주소가 없어요. CONFIG.HANDOFF.URL 또는 단계의 url을 넣어 주세요.`);
  else if (!/^https:\/\//.test(s.url || H.URL)) errors.push(`${s.key}: 외부 도구 주소는 https:// 로 시작해야 해요.`);
  (s.packFrom || []).forEach(k => {
    const t = STEPS.find(x => x.key === k);
    if (!t) errors.push(`${s.key}: packFrom의 "${k}" 단계가 없어요.`);
    else if (!t.upload) errors.push(`${s.key}: packFrom의 "${k}"는 업로드가 없는 단계예요.`);
    else if (t.no >= s.no) errors.push(`${s.key}: packFrom의 "${k}"가 이 단계보다 뒤에 있어요.`);
  });
  if (s.gallery && !(CONFIG.GALLERY && CONFIG.GALLERY.SHEET)) errors.push(`${s.key}: gallery: true인데 CONFIG.GALLERY.SHEET가 없어요.`);
});

const prefixes = STEPS.filter(s => s.kind !== 'handoff').map(s => String(s.file).toLowerCase());
prefixes.forEach((p, i) => prefixes.forEach((q, j) => {
  if (i !== j && q.startsWith(p)) warns.push(`file "${p}"가 "${q}"의 앞부분과 같아요. 다른 파일이 내려갈 수 있어요.`);
}));
const mode = CONFIG.UPLOAD && CONFIG.UPLOAD.CHECK;
if (!['none', 'marker', 'required'].includes(mode)) errors.push(`CONFIG.UPLOAD.CHECK는 none / marker / required 중 하나여야 해요. (지금: ${mode})`);
if (mode !== 'none') STEPS.filter(s => s.upload && !s.marker).forEach(s => warns.push(`${s.key}: CHECK=${mode}인데 marker가 없어요. 이 단계는 표지 검사를 건너뛰어요.`));
if (mode === 'required') STEPS.filter(s => s.upload && !s.requiredItems.length).forEach(s => warns.push(`${s.key}: CHECK=required인데 requiredItems가 비어 있어요.`));

console.log(`단계 ${STEPS.length}개: ` + STEPS.map(s => `${s.no}.${s.title}${s.kind === 'handoff' ? '(외부 도구)' : s.upload ? '' : '(업로드 없음)'}`).join(' → '));
if (A.OPEN_AT || A.CLOSE_AT) console.log(`접속 기간: ${A.OPEN_AT || '제한 없음'} ~ ${A.CLOSE_AT || '제한 없음'}${A.PREVIEW_KEY ? ' (미리보기 키 있음)' : ''}`);
if (hand.length) console.log('외부 도구: ' + hand.map(s => `${s.title} → ${s.url || H.URL || '(주소 없음)'}${s.gallery ? ' + 참고 이미지 고르기' : ''}`).join(', ') + '  ※ 비밀키는 setupHandoffSecret()로 스크립트 속성에');
console.log(`업로드 검사: ${mode}, 최대 ${CONFIG.UPLOAD.MAX_MB}MB`);
console.log(`저장 위치: 폴더 ${CONFIG.PARENT_FOLDER_ID || '(없음)'} 아래 'YYYY-MM-DD_${CONFIG.ROOT_FOLDER_NAME}'`);
warns.forEach(w => console.log('⚠️ ' + w));
errors.forEach(e => console.log('❌ ' + e));
if (!errors.length) console.log('✅ 설정 점검 통과');

if (stepKey && samplePath) {
  const step = STEPS.find(s => s.key === stepKey);
  if (!step) { console.error(`❌ 단계 "${stepKey}"가 없어요.`); process.exit(1); }
  let raw = readFileSync(samplePath);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { text = new TextDecoder('euc-kr').decode(raw); }
  text = api.cleanText_(text);
  const from = step.marker && text.includes(step.marker) ? text.slice(text.indexOf(step.marker)) : text;
  const fields = api.parseResult_(from);
  console.log(`\n── ${step.title} 샘플 파싱: 항목 ${fields.length}개 ──`);
  const flat = api.flatten_(fields, step.flatKeys === 'item');
  Object.entries(flat).forEach(([k, v]) => console.log(`[${k}] ${String(v).replace(/\n/g, ' ⏎ ').slice(0, 100)}`));
  const problems = api.checkUpload_(step, text, fields, false);
  console.log(problems.length ? `\n업로드 검사(${mode}): 거절\n· ` + problems.join('\n· ') : `\n업로드 검사(${mode}): 통과`);
}
process.exit(errors.length ? 1 : 0);
