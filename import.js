/* Room Selections — reading a file picked with "Import plan".
 *
 * Accepts:
 *   - a Lagarsoft .zip: only the DXF floor plan inside is read. The 3D model and
 *     meta.json (which holds the GPS location) are ignored. The whole zip is kept
 *     as the private archive copy.
 *   - a PNG or JPG, such as a SketchUp top view. A display copy (longest side
 *     2400 px, JPEG, white background) is made for showing on phones.
 * The file type is checked from its first bytes, not its name, because the
 * iPhone Files picker does not always keep extensions reliable.
 */
(function () {
  'use strict';

  var MAX_BYTES = 50 * 1024 * 1024;
  var MAX_SIDE = 2400;

  function baseName(n) {
    return String(n || '').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').trim() || 'Plan';
  }

  async function readFile(file) {
    if (!file) throw new Error('No file was chosen.');
    if (file.size > MAX_BYTES) throw new Error('That file is over 50 MB. Lagarsoft zips and plan images are usually much smaller.');
    var b = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    var isZip = b[0] === 0x50 && b[1] === 0x4B && b[2] === 0x03 && b[3] === 0x04;
    var isPng = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47;
    var isJpg = b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF;
    if (isZip) return readZip(file);
    if (isPng || isJpg) return readImage(file, isPng ? 'image/png' : 'image/jpeg');
    if (/\.dxf$/i.test(file.name)) return fromDxf(await file.text(), baseName(file.name), file, 'application/dxf');
    if (/\.(heic|heif)$/i.test(file.name) || /hei[cf]/i.test(file.type || '')) {
      throw new Error('That picture is in HEIC format. Export the plan as PNG or JPG instead.');
    }
    throw new Error('This takes a Lagarsoft .zip or a PNG/JPG image. "' + file.name + '" is neither.');
  }

  function fromDxf(text, name, file, contentType) {
    var parsed = window.PlanView.parseDXF(text);
    return {
      kind: 'scan', name: name, geometry: parsed.geometry, rotation_deg: parsed.rotation_deg,
      display_image: null, file: file, fileName: file.name || (name + '.zip'), contentType: contentType
    };
  }

  async function readZip(file) {
    if (!window.JSZip) throw new Error('The unzip tool did not load. Check your connection and try again.');
    var zip;
    try { zip = await window.JSZip.loadAsync(file); }
    catch (e) { throw new Error('That zip file could not be opened.'); }
    var found = [];
    zip.forEach(function (path, entry) {
      if (entry.dir) return;
      if (!/\.dxf$/i.test(path)) return;
      if (/(^|\/)__MACOSX\//.test(path) || /(^|\/)\._/.test(path)) return;
      found.push(entry);
    });
    if (!found.length) throw new Error('This zip has no DXF floor plan in it. Is it a Lagarsoft export?');
    var text = await found[0].async('string');
    return fromDxf(text, baseName(found[0].name), file, 'application/zip');
  }

  function readImage(file, contentType) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth, h = img.naturalHeight;
          var k = Math.min(1, MAX_SIDE / Math.max(w, h));
          var cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
          var c = document.createElement('canvas');
          c.width = cw; c.height = ch;
          var g = c.getContext('2d');
          g.fillStyle = '#ffffff';            // transparent PNGs would otherwise turn black as JPEG
          g.fillRect(0, 0, cw, ch);
          g.drawImage(img, 0, 0, cw, ch);
          var data = c.toDataURL('image/jpeg', 0.85);
          URL.revokeObjectURL(url);
          resolve({
            kind: 'image', name: baseName(file.name), geometry: { v: 1, w: cw, h: ch }, rotation_deg: 0,
            display_image: data, file: file, fileName: file.name || 'plan.jpg', contentType: contentType
          });
        } catch (e) {
          URL.revokeObjectURL(url);
          reject(new Error('That image could not be read.'));
        }
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('That image could not be read.')); };
      img.src = url;
    });
  }

  window.RSImport = { readFile: readFile };
})();
