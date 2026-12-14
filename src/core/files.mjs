import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isUtf8 } from 'node:buffer';

export class ToolkitError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}
export function check(condition, code, message, details) {
  if (!condition) throw new ToolkitError(code, message, details);
}
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const hash = value => crypto.createHash('sha256').update(value).digest('hex');
export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!object(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}
export function keys(value, allowed, where) {
  check(object(value), 'INVALID', `${where} must be an object`);
  for (const key of Object.keys(value)) check(allowed.includes(key), 'INVALID', `Unknown ${where} field: ${key}`);
}
export function readJson(file) {
  try {
    const stat = fs.lstatSync(file);
    check(stat.isFile(), 'INVALID', `Not a regular file: ${file}`);
    check(stat.size <= 1024 * 1024, 'INVALID', `JSON file too large: ${file}`);
    const data = fs.readFileSync(file);
    check(isUtf8(data), 'INVALID', `JSON must be UTF-8: ${file}`);
    return JSON.parse(data.toString('utf8'));
  } catch (error) {
    if (error instanceof ToolkitError) throw error;
    throw new ToolkitError('INVALID', `Cannot read JSON: ${file} (${error.code ?? 'invalid JSON'})`);
  }
}
export function inside(root, relative) {
  check(typeof relative === 'string' && relative.length > 0 && !path.isAbsolute(relative)
    && !relative.includes('\\') && !relative.includes('\0')
    && relative.split('/').every(part => part && part !== '.' && part !== '..'), 'PATH', 'Expected a relative resource path');
  let file = root, stat;
  for (const part of relative.split('/')) {
    file = path.join(file, part);
    stat = fs.lstatSync(file);
    check(!stat.isSymbolicLink(), 'PATH', `Symlinks are not allowed in tools: ${relative}`);
  }
  check(stat.isFile(), 'PATH', `Not a regular resource: ${relative}`);
  return file;
}
export function treeDigest(root) {
  const digest = crypto.createHash('sha256');
  let files = 0;
  let bytes = 0;
  function visit(directory, prefix = '') {
    for (const name of fs.readdirSync(directory).sort()) {
      const file = path.join(directory, name);
      const relative = prefix + name;
      const stat = fs.lstatSync(file);
      check(!stat.isSymbolicLink(), 'PATH', `Tool contains a symlink: ${relative}`);
      if (stat.isDirectory()) visit(file, `${relative}/`);
      else {
        check(stat.isFile(), 'PATH', `Tool contains a non-file: ${relative}`);
        bytes += stat.size;
        check(++files <= 10000 && bytes <= 32 * 1024 * 1024, 'INVALID', 'Tool exceeds 10000 files / 32 MiB; keep data outside its source directory');
        digest.update(`${relative}\0${stat.mode & 0o777}\0${stat.size}\0`);
        digest.update(fs.readFileSync(file));
      }
    }
  }
  visit(root);
  return digest.digest('hex');
}
export function executable(name) {
  for (const directory of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const file = path.resolve(directory, name);
    try {
      if (fs.statSync(file).isFile()) {
        fs.accessSync(file, fs.constants.X_OK);
        return file;
      }
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error;
    }
  }
  return null;
}
