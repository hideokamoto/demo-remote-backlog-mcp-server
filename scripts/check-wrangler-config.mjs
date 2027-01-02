import { readFileSync } from 'node:fs';

function stripJsoncComments(source) {
  let result = '';
  let inString = false;
  let escaped = false;

  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    const next = source[index + 1];

    if (inString) {
      result += char;
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      result += char;
      continue;
    }

    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index++;
      result += '\n';
      continue;
    }

    if (char === '/' && next === '*') {
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) index++;
      index++;
      continue;
    }

    result += char;
  }

  return result;
}

function parseJsonc(source) {
  const withoutBom = source.replace(/^\uFEFF/, '');
  const withoutComments = stripJsoncComments(withoutBom);
  return JSON.parse(withoutComments.replace(/,\s*([}\]])/g, '$1'));
}

const config = parseJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
const failures = [];

for (const [key, expected] of [
  ['workers_dev', false],
  ['preview_urls', false],
]) {
  if (config[key] !== expected) {
    failures.push(`${key} must be ${expected}`);
  }
}

if (failures.length > 0) {
  console.error(`wrangler.jsonc exposure guard failed: ${failures.join(', ')}`);
  process.exit(1);
}

console.log('wrangler.jsonc exposure guard passed');
