'use strict';
/**
 * multer 瀏覽器版：從 dispatch() 先解析好的 req._formData 取出欄位與檔案。
 * 支援 single / array / fields / none / any、diskStorage（寫入虛擬檔案系統）、memoryStorage、fileSize / files 限制。
 */
const { Buffer } = require('./buffer');
const fs = require('./fs');
const path = require('./path');

class MulterError extends Error {
  constructor(code, field) {
    super(code);
    this.name = 'MulterError';
    this.code = code;
    this.field = field;
  }
}

const call = (fnOrValue, req, file) => new Promise((resolve, reject) => {
  if (typeof fnOrValue !== 'function') { resolve(fnOrValue); return; }
  fnOrValue(req, file, (err, v) => (err ? reject(err) : resolve(v)));
});

function appendField(body, name, value) {
  if (name in body) body[name] = [].concat(body[name], value);
  else body[name] = value;
}

function multer({ storage = { kind: 'memory' }, limits = {} } = {}) {
  const make = (spec) => (req, _res, cb) => {
    (async () => {
      req.body = req.body || {};
      const fd = req._formData;
      const list = [];
      const byField = {};
      const publish = () => {
        if (spec.kind === 'single') req.file = list[0];
        else if (spec.kind === 'fields') req.files = byField;
        else if (spec.kind === 'array' || spec.kind === 'any') req.files = list;
      };
      publish();
      if (!fd) return;
      const counts = {};
      for (const [name, value] of fd.entries()) {
        if (typeof value === 'string') { appendField(req.body, name, value); continue; }
        if (!value.name && !value.size) continue; // 未選檔案的空欄位
        const max = spec.max(name);
        if (!max) throw new MulterError('LIMIT_UNEXPECTED_FILE', name);
        counts[name] = (counts[name] || 0) + 1;
        if (counts[name] > max) throw new MulterError('LIMIT_UNEXPECTED_FILE', name);
        if (limits.files && list.length + 1 > limits.files) throw new MulterError('LIMIT_FILE_COUNT', name);
        if (limits.fileSize && value.size > limits.fileSize) throw new MulterError('LIMIT_FILE_SIZE', name);
        const buf = Buffer.from(new Uint8Array(await value.arrayBuffer()));
        const file = {
          fieldname: name, originalname: value.name || 'blob', encoding: '7bit',
          mimetype: value.type || 'application/octet-stream', size: buf.length,
        };
        if (storage.kind === 'disk') {
          const destination = await call(storage.destination, req, file);
          const filename = await call(storage.filename, req, file);
          const p = path.join(destination, filename);
          fs.writeFileSync(p, buf);
          Object.assign(file, { destination, filename, path: p });
        } else {
          file.buffer = buf;
        }
        list.push(file);
        (byField[name] = byField[name] || []).push(file);
        publish();
      }
    })().then(() => cb(), (err) => cb(err));
  };

  return {
    single: (name) => make({ kind: 'single', max: (n) => (n === name ? 1 : 0) }),
    array: (name, maxCount = Infinity) => make({ kind: 'array', max: (n) => (n === name ? maxCount : 0) }),
    fields: (defs) => make({ kind: 'fields', max: (n) => (defs.find((d) => d.name === n)?.maxCount ?? (defs.some((d) => d.name === n) ? Infinity : 0)) }),
    none: () => make({ kind: 'none', max: () => 0 }),
    any: () => make({ kind: 'any', max: () => Infinity }),
  };
}

multer.diskStorage = ({ destination, filename }) => ({ kind: 'disk', destination, filename });
multer.memoryStorage = () => ({ kind: 'memory' });
multer.MulterError = MulterError;

module.exports = multer;
