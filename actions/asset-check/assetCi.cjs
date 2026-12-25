// Generated from src/assetCi.ts by npm run build:asset-action.
"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/assetCi.ts
var assetCi_exports = {};
__export(assetCi_exports, {
  compareAssetCi: () => compareAssetCi,
  formatAssetCiReport: () => formatAssetCiReport,
  runAssetCiCli: () => runAssetCiCli
});
module.exports = __toCommonJS(assetCi_exports);

// src/assetInventory.ts
var import_node_fs = require("node:fs");
var fs = __toESM(require("node:fs/promises"));
var path = __toESM(require("node:path"));

// src/assetFormats.ts
var import_node_zlib = require("node:zlib");
var import_node_util = require("node:util");

// src/xmlLite.ts
var MAX_XML_ELEMENTS = 5e5;
function isXml(data) {
  let at = data.length >= 3 && data[0] === 239 && data[1] === 187 && data[2] === 191 ? 3 : 0;
  while (at < data.length && (data[at] === 32 || data[at] === 9 || data[at] === 10 || data[at] === 13)) {
    at++;
  }
  return data[at] === 60;
}
var ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
var TAG = /<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
function decode(value) {
  return value.includes("&") ? value.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]+);/gi, (match, name) => {
    if (name[0] !== "#") {
      return ENTITIES[name.toLowerCase()] ?? match;
    }
    const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 1114111 ? String.fromCodePoint(code) : match;
  }) : value;
}
function parseXml(source) {
  const root = { name: "", attributes: {}, children: [], text: "" };
  const stack = [root];
  let at = source.charCodeAt(0) === 65279 ? 1 : 0, elements = 0;
  while (at < source.length) {
    const open2 = source.indexOf("<", at), current = stack[stack.length - 1];
    if (open2 < 0) {
      current.text += decode(source.slice(at));
      break;
    }
    if (open2 > at) {
      current.text += decode(source.slice(at, open2));
    }
    if (source.startsWith("<!--", open2)) {
      const end = source.indexOf("-->", open2 + 4);
      if (end < 0) {
        throw new Error("XML comment is not closed.");
      }
      at = end + 3;
    } else if (source.startsWith("<![CDATA[", open2)) {
      const end = source.indexOf("]]>", open2 + 9);
      if (end < 0) {
        throw new Error("XML CDATA section is not closed.");
      }
      current.text += source.slice(open2 + 9, end);
      at = end + 3;
    } else if (source[open2 + 1] === "?" || source[open2 + 1] === "!") {
      const end = source.indexOf(">", open2);
      if (end < 0) {
        throw new Error("XML declaration is not closed.");
      }
      at = end + 1;
    } else if (source[open2 + 1] === "/") {
      const end = source.indexOf(">", open2);
      if (end < 0 || stack.length < 2 || source.slice(open2 + 2, end).trim() !== current.name) {
        throw new Error(`XML closing tag does not match <${current.name}>.`);
      }
      stack.pop();
      at = end + 1;
    } else {
      TAG.lastIndex = open2;
      const tag = TAG.exec(source);
      if (!tag) {
        throw new Error("XML contains a malformed tag.");
      }
      if (++elements > MAX_XML_ELEMENTS) {
        throw new Error("This XML file exceeds the 500,000-element inspection limit.");
      }
      if (stack.length > 64) {
        throw new Error("XML nesting exceeds 64 levels.");
      }
      const element = { name: tag[1], attributes: {}, children: [], text: "" };
      for (const attribute of tag[2].matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        element.attributes[attribute[1]] = decode(attribute[2] ?? attribute[3]);
      }
      current.children.push(element);
      if (!tag[3]) {
        stack.push(element);
      }
      at = open2 + tag[0].length;
    }
  }
  if (stack.length !== 1) {
    throw new Error(`XML element <${stack[stack.length - 1].name}> is not closed.`);
  }
  if (root.children.length !== 1) {
    throw new Error("XML must contain exactly one root element.");
  }
  return root.children[0];
}

// src/assetFormats.ts
var inflate = (0, import_node_util.promisify)(import_node_zlib.inflateRaw);
var MAX_ASSET_BYTES = 64 * 1024 * 1024;
var MAX_RESOURCE_BYTES = 128 * 1024 * 1024;
var MAX_PREVIEW_PIXELS = 1024 * 1024;
function need(data, offset, length) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > data.length) {
    throw new Error("Truncated asset data or an invalid byte offset.");
  }
}
function resourcePageSize(flags) {
  const units = (flags >>> 27 & 1) + (flags >>> 26 & 1) * 2 + (flags >>> 25 & 1) * 4 + (flags >>> 24 & 1) * 8 + (flags >>> 17 & 127) * 16 + (flags >>> 11 & 63) * 32 + (flags >>> 7 & 15) * 64 + (flags >>> 5 & 3) * 128 + (flags >>> 4 & 1) * 256;
  return 512 * 2 ** (flags & 15) * units;
}
function inspectResourceHeader(data, extension) {
  if (extension === ".ymf" || extension === ".ymt") {
    const bom = data.length >= 2 ? data.readUInt16BE(0) : 0;
    if (isXml(data) || extension === ".ymt" && (bom === 65534 || bom === 65279)) {
      return { container: "XML", notes: [] };
    }
  }
  const container = data.subarray(0, 4).toString("latin1");
  if (container === "FXAP") {
    return { container: "FXAP (asset escrow)", notes: ["Encrypted asset escrow content cannot be inspected."] };
  }
  if (container === "RSC7") {
    need(data, 0, 16);
    return {
      container,
      version: data.readUInt32LE(4),
      systemBytes: resourcePageSize(data.readUInt32LE(8)),
      graphicsBytes: resourcePageSize(data.readUInt32LE(12)),
      notes: []
    };
  }
  if (container === "RSC8") {
    need(data, 0, 16);
    const flags = data.readUInt32LE(4);
    const compression = flags >>> 8 & 31;
    return {
      container,
      version: flags & 255,
      systemBytes: data.readUInt32LE(8) & 2147483632,
      graphicsBytes: data.readUInt32LE(12) & 2147483632,
      notes: [
        `RSC8 header only; payload decoding is unsupported (${compression === 0 ? "zlib" : compression === 1 ? "Oodle" : compression === 31 ? "uncompressed" : `compression ${compression}`}).`,
        flags & 16777216 ? "The header marks the resource as unencrypted." : "The header marks the resource as encrypted.",
        "RSC8 is a container family, not proof of GTA V Enhanced compatibility."
      ]
    };
  }
  return {
    container: container === "PSIN" ? "PSO" : /^RBF/.test(container) ? "RBF" : "Unrecognized",
    notes: ["This binary layout is not decoded by the asset browser."]
  };
}

// src/assetEdition.ts
function streamFolderOf(relative2) {
  const slash = relative2.indexOf("/");
  const root = slash < 0 ? relative2 : relative2.slice(0, slash);
  const name = process.platform === "win32" ? root.toLowerCase() : root;
  return name === "stream" || name === "stream_enhanced" ? name : void 0;
}
function selectStream(edition, directories) {
  if (edition === "enhanced" && directories.stream_enhanced !== "absent") {
    return directories.stream_enhanced === "present" ? { edition, streamFolder: "stream_enhanced", streamStatus: "dedicated" } : { edition, streamFolder: null, streamStatus: "unknown" };
  }
  if (directories.stream === "present") {
    return { edition, streamFolder: "stream", streamStatus: edition === "enhanced" ? "fallback" : "dedicated" };
  }
  return { edition, streamFolder: null, streamStatus: directories.stream === "absent" ? "none" : "unknown" };
}
function availableInEdition(relative2, selection) {
  const folder = relative2.includes("/") ? streamFolderOf(relative2) : void 0;
  return !folder || folder === selection.streamFolder;
}
function streamCoverageComplete(inventory, folder) {
  return !inventory.incomplete && !inventory.skippedDirectories.some((directory) => streamFolderOf(directory) === folder);
}
function streamFiles(inventory) {
  const files = { stream: /* @__PURE__ */ new Map(), stream_enhanced: /* @__PURE__ */ new Map() };
  for (const relative2 of inventory.files) {
    const folder = streamFolderOf(relative2);
    const slash = relative2.lastIndexOf("/");
    if (!folder || slash < 0) {
      continue;
    }
    const key = relative2.slice(slash + 1).toLowerCase();
    if (!files[folder].has(key)) {
      files[folder].set(key, relative2);
    }
  }
  return files;
}
function editionInventory(inventory, edition, files, vehicles) {
  const selection = selectStream(edition, inventory.streamDirectories);
  const entries = inventory.entries.filter((entry) => availableInEdition(entry.path, selection));
  const ids = new Set(entries.map((entry) => entry.id));
  const issues = inventory.issues.filter((issue) => (!issue.assetId || ids.has(issue.assetId)) && (!issue.path || availableInEdition(issue.path, selection)));
  const notes = [...inventory.notes, ...vehicles.notes];
  const label = edition === "enhanced" ? "Enhanced" : "Legacy";
  const otherLabel = edition === "enhanced" ? "Legacy" : "Enhanced";
  const folder = selection.streamFolder;
  const other = selectStream(edition === "enhanced" ? "legacy" : "enhanced", inventory.streamDirectories);
  if (selection.streamStatus === "unknown") {
    notes.push(`The ${label} stream folder could not be determined. Only files outside the reserved stream directories are shown.`);
  }
  if (folder === "stream_enhanced" && !files[folder].size && streamCoverageComplete(inventory, folder)) {
    issues.push({ severity: "info", message: "Enhanced selects the empty stream_enhanced folder and skips stream. Add Enhanced-ready files to stream_enhanced if this resource should stream assets on Enhanced." });
  }
  const byPath = new Map(inventory.entries.map((entry) => [entry.path, entry]));
  if (selection.streamStatus !== "unknown" && other.streamStatus !== "unknown" && folder !== other.streamFolder) {
    notes.push("Edition differences compare streamed filenames across subfolders. Each edition can intentionally ship its own set.");
    for (const candidate of [folder, other.streamFolder]) {
      if (!candidate) {
        continue;
      }
      const counterpart = candidate === folder ? other.streamFolder : folder;
      const owner = candidate === folder ? label : otherLabel;
      const compared = candidate === folder ? otherLabel : label;
      const complete = !counterpart || streamCoverageComplete(inventory, counterpart);
      for (const [key, relative2] of files[candidate]) {
        if (counterpart && files[counterpart].has(key)) {
          continue;
        }
        const entry = byPath.get(relative2);
        if (!entry) {
          continue;
        }
        issues.push({
          severity: "info",
          assetId: candidate === folder ? entry.id : void 0,
          message: complete ? `${owner}-only streamed filename: ${relative2}.` : `${relative2} was found for ${owner}. Its ${compared} counterpart is unverified because the scan is partial.`
        });
      }
    }
  }
  if (folder) {
    const complete = streamCoverageComplete(inventory, folder);
    const opposite = other.streamFolder && other.streamFolder !== folder ? files[other.streamFolder] : void 0;
    const available = files[folder];
    for (const dependency of vehicles.dependencies) {
      if (!dependency.declared && !availableInEdition(dependency.metadata, selection)) {
        continue;
      }
      const model = available.get(dependency.model.toLowerCase() + ".yft");
      const dictionary = dependency.dictionary.toLowerCase() + ".ytd";
      if (!model || available.has(dictionary)) {
        continue;
      }
      const elsewhere = opposite?.get(dictionary);
      let evidence = `${dependency.metadata} names ${dictionary} (txdName) for ${model}.`;
      if (!dependency.declared) {
        evidence += " Its VEHICLE_METADATA_FILE declaration is unverified.";
      }
      let message;
      if (!complete) {
        message = `${evidence} No match was seen in ${folder}. Its presence is unverified because the scan is partial.`;
      } else if (elsewhere) {
        message = `${evidence} ${label} skips ${elsewhere}. Add ${dictionary} built for ${label} to ${folder}, or verify that the base game or another resource supplies it.`;
      } else {
        message = `${evidence} No local match in ${folder}. Verify whether the base game or another resource supplies this dictionary.`;
      }
      const metadataId = byPath.get(dependency.metadata)?.id;
      issues.push({
        severity: complete && elsewhere && dependency.declared ? "warning" : "info",
        message,
        vehicle: dependency,
        assetId: byPath.get(model)?.id ?? (metadataId && ids.has(metadataId) ? metadataId : void 0)
      });
    }
  }
  return { ...selection, entries, issues, notes, totalBytes: entries.reduce((sum, entry) => sum + entry.size, 0) };
}

// src/audioPaths.ts
var AUDIO_REL_SUFFIXES = /* @__PURE__ */ new Map([
  ["AUDIO_GAMEDATA", "151.rel"],
  ["AUDIO_SOUNDDATA", "54.rel"],
  ["AUDIO_SYNTHDATA", "10.rel"],
  ["AUDIO_DYNAMIXDATA", "15.rel"],
  ["AUDIO_SPEECHDATA", "4.rel"]
]);
function compiledAudioPath(dataType, declared) {
  const suffix = dataType && AUDIO_REL_SUFFIXES.get(dataType.toUpperCase());
  return suffix && /\.dat$/i.test(declared) ? declared + suffix : void 0;
}
var REL_FAMILIES = /* @__PURE__ */ new Set([4, 10, 15, 16, 22, 54, 149, 150, 151]);
function isAudioRelFamily(value) {
  return REL_FAMILIES.has(value);
}

// src/assetInventory.ts
var MAX_INVENTORY_FILES = 5e3;
var TYPES = {
  ".ytd": "texture",
  ".dds": "texture",
  ".ydr": "model",
  ".ydd": "model",
  ".yft": "model",
  ".ybn": "model",
  ".ymap": "map",
  ".ytyp": "map",
  ".ymf": "map",
  ".ymf.xml": "map",
  ".ymt": "map",
  ".ynv": "map",
  ".ynd": "map",
  ".ypt": "map",
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".webp": "image",
  ".gif": "image",
  ".bmp": "image",
  ".svg": "image",
  ".wav": "audio",
  ".mp3": "audio",
  ".ogg": "audio",
  ".m4a": "audio",
  ".awc": "audio",
  ".webm": "video",
  ".mp4": "video",
  ".meta": "metadata",
  ".xml": "metadata",
  ".json": "metadata",
  ".gxt2": "metadata",
  ".ycd": "other",
  ".yld": "other"
};
function assetHash(value) {
  if (/[^\x00-\x7f]/.test(value)) {
    throw new Error("Name hashes are available for ASCII asset names only.");
  }
  let hash = 0;
  for (const byte of Buffer.from(value.toLowerCase(), "utf8")) {
    hash = hash + byte >>> 0;
    hash = hash + (hash << 10) >>> 0;
    hash ^= hash >>> 6;
  }
  hash = hash + (hash << 3) >>> 0;
  hash ^= hash >>> 11;
  return hash + (hash << 15) >>> 0;
}
function assetContained(root, filename) {
  const relative2 = path.relative(root, filename);
  return relative2 === "" || !path.isAbsolute(relative2) && relative2 !== ".." && !relative2.startsWith(`..${path.sep}`);
}
function relativePath(value) {
  if (!value || value.includes("\0") || value.includes("\\") || value.startsWith("/") || /^[a-z]:/i.test(value) || value.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("Choose a file inside the resource.");
  }
  return value;
}
async function readAssetBytes(root, relative2, limit, headerOnly = false) {
  const canonicalRoot = await fs.realpath(root);
  const logical = path.join(canonicalRoot, ...relativePath(relative2).split("/"));
  const canonical = await fs.realpath(logical);
  if (!assetContained(canonicalRoot, canonical)) {
    throw new Error("The asset resolves outside the selected resource.");
  }
  const handle = await fs.open(canonical, import_node_fs.constants.O_RDONLY | (import_node_fs.constants.O_NONBLOCK ?? 0) | (import_node_fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat2 = await handle.stat();
    const current = await fs.realpath(logical);
    const currentStat = await fs.stat(current);
    if (!stat2.isFile() || current !== canonical || !assetContained(canonicalRoot, current) || stat2.dev !== currentStat.dev || stat2.ino !== currentStat.ino) {
      throw new Error("The asset changed or is not a regular file.");
    }
    if (!headerOnly && stat2.size > limit) {
      throw new Error(`This asset exceeds the ${Math.floor(limit / 1024 / 1024)} MiB inspection limit.`);
    }
    const bytes = Buffer.alloc(Math.min(stat2.size, limit));
    let offset = 0;
    while (offset < bytes.length) {
      const read = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!read.bytesRead) {
        throw new Error("The asset was truncated while being read.");
      }
      offset += read.bytesRead;
    }
    return bytes;
  } finally {
    await handle.close();
  }
}
function newAssetInventory(root, streamDirectories) {
  return {
    root,
    entries: [],
    files: /* @__PURE__ */ new Set(),
    directories: /* @__PURE__ */ new Set([""]),
    streamDirectories,
    issues: [],
    notes: [],
    incomplete: false,
    skippedDirectories: [],
    matchingBudget: 32e6
  };
}
function assetFileType(filename) {
  const extension = (/(?:\.dat\d+\.rel|\.ymf\.xml)$/i.exec(filename)?.[0] ?? path.extname(filename)).toLowerCase();
  const category = extension.startsWith(".dat") && (extension === ".dat" || extension.endsWith(".rel")) ? "audio" : TYPES[extension];
  return category ? { extension, category } : void 0;
}
async function inspectInventoryFile(inventory, relative2, size, type, readHeader) {
  const { extension, category } = type;
  let format = extension.slice(1).toUpperCase();
  if (extension === ".dat") {
    const header = await readHeader(8);
    if (header.length !== 8 || !isAudioRelFamily(header.readUInt32LE(0))) {
      return;
    }
    const dataLength = header.readUInt32LE(4);
    if (dataLength < 4 || dataLength + 28 > size) {
      return;
    }
    format = `DAT${header.readUInt32LE(0)} REL`;
  }
  const name = path.posix.basename(relative2).slice(0, -extension.length);
  const entry = {
    id: String(inventory.entries.length),
    path: relative2,
    name,
    category,
    extension,
    size,
    hash: /^[\x00-\x7f]*$/.test(name) ? assetHash(name) : void 0,
    format,
    issues: []
  };
  if (!size) {
    entry.issues.push("File is empty.");
  }
  if (extension.startsWith(".y") && extension !== ".ymf.xml" || extension === ".dds") {
    const header = await readHeader(160);
    if (extension === ".dds") {
      if (header.length < 128 || header.toString("latin1", 0, 4) !== "DDS " || header.readUInt32LE(4) !== 124 || header.readUInt32LE(76) !== 32) {
        entry.issues.push("Invalid or truncated DDS header.");
      }
    } else {
      const info = inspectResourceHeader(header, extension);
      entry.format = info.container + (info.version !== void 0 ? ` v${info.version}` : "");
      if (info.container === "Unrecognized") {
        entry.issues.push("Unknown container header; format validation is unavailable.");
      }
      if (info.container === "RSC7" && (!info.systemBytes || info.systemBytes + (info.graphicsBytes ?? 0) > 128 * 1024 * 1024)) {
        entry.issues.push("Resource pages are empty or exceed the bounded inspection limit.");
      }
    }
  }
  inventory.entries.push(entry);
}
function finishAssetInventory(result) {
  const streamed = /* @__PURE__ */ new Map();
  for (const entry of result.entries) {
    for (const message of entry.issues) {
      result.issues.push({ severity: message.startsWith("Unknown") ? "info" : "warning", message: `${entry.path}: ${message}`, assetId: entry.id });
    }
    const folder = streamFolderOf(entry.path);
    if (folder && entry.path.includes("/")) {
      const key = folder + "/" + entry.name.toLowerCase() + entry.extension;
      const group = streamed.get(key);
      if (group) {
        group.push(entry);
      } else {
        streamed.set(key, [entry]);
      }
    }
  }
  for (const entries of streamed.values()) {
    if (entries.length > 1) {
      for (const entry of entries) {
        result.issues.push({ severity: "warning", assetId: entry.id, message: `Duplicate streamed asset name: ${entry.path} (${entries.length} files).` });
      }
    }
  }
}
function assetGlobMatches(pattern, filename) {
  if (pattern.length > 4096 || filename.length > 4096 || pattern.length * filename.length > 1e6) {
    return false;
  }
  let previous = new Uint8Array(filename.length + 1);
  previous[0] = 1;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    let wildcard = c === "*" ? "star" : c === "?" ? "question" : "literal";
    if (c === "*" && pattern[i + 1] === "*") {
      i++;
      if (pattern[i + 1] === "/") {
        i++;
        wildcard = "directories";
      } else {
        wildcard = "globstar";
      }
    }
    const next = new Uint8Array(filename.length + 1);
    if (wildcard === "star" || wildcard === "globstar" || wildcard === "directories") {
      next[0] = previous[0];
    }
    let prefix = previous[0];
    for (let j = 1; j <= filename.length; j++) {
      const char = filename[j - 1];
      if (wildcard === "star" || wildcard === "globstar") {
        next[j] = previous[j] || (next[j - 1] && (wildcard === "globstar" || char !== "/") ? 1 : 0);
      } else if (wildcard === "directories") {
        next[j] = previous[j] || (prefix && char === "/" ? 1 : 0);
      } else {
        next[j] = previous[j - 1] && (wildcard === "question" ? char !== "/" : char === c) ? 1 : 0;
      }
      prefix ||= previous[j];
    }
    previous = next;
  }
  return previous[filename.length] === 1;
}
function declarationTargets(declaration, inventory) {
  const value = declaration.value.replace(/\\/g, "/");
  if (value.startsWith("@")) {
    return { matches: [], note: "Reference to another resource; not checked by this resource scan." };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//")) {
    return { matches: [], note: "External URI; not checked by the local inventory." };
  }
  if (value.startsWith("/") || value.split("/").includes("..")) {
    return { matches: [], note: "Path escapes the resource; not followed.", missing: true };
  }
  const pattern = value.replace(/^\.\//, "");
  const candidates = declaration.dataType === "AUDIO_WAVEPACK" ? inventory.directories : inventory.files;
  const result = matchDeclarationPath(pattern, candidates, inventory);
  const compiled = compiledAudioPath(declaration.dataType, pattern);
  if (!compiled) {
    return result;
  }
  const rel = matchDeclarationPath(compiled, candidates, inventory);
  if (!result.matches.length) {
    return { ...rel.missing && result.unverified ? result : rel, truncated: result.truncated || rel.truncated };
  }
  return { ...result, matches: [...result.matches, ...rel.matches], truncated: result.truncated || rel.truncated };
}
function matchDeclarationPath(pattern, candidates, inventory) {
  const comparison = (value) => process.platform === "win32" ? value.toLowerCase() : value;
  const matchPattern = comparison(pattern);
  const fixedPrefix = matchPattern.split(/[?*]/)[0];
  let incomplete = inventory.incomplete || inventory.skippedDirectories.some((directory) => matchPattern === comparison(directory) || matchPattern.startsWith(comparison(directory) + "/") || /[?*]/.test(pattern) && comparison(directory).startsWith(fixedPrefix));
  const matches = [];
  let truncated = false;
  if (!/[?*]/.test(pattern)) {
    if (candidates.has(pattern)) {
      matches.push(pattern);
    } else if (process.platform === "win32") {
      const actual = [...candidates].find((candidate) => comparison(candidate) === matchPattern);
      if (actual) {
        matches.push(actual);
      }
    }
  } else {
    for (const filename of candidates) {
      const matchFilename = comparison(filename);
      if (!matchFilename.startsWith(fixedPrefix)) {
        continue;
      }
      const cost = pattern.length * filename.length;
      if (cost > 1e6 || cost > inventory.matchingBudget || pattern.length > 4096 || filename.length > 4096) {
        incomplete = true;
        truncated = true;
        break;
      }
      inventory.matchingBudget -= cost;
      if (assetGlobMatches(matchPattern, matchFilename)) {
        matches.push(filename);
      }
    }
  }
  return {
    matches,
    missing: !matches.length && !incomplete,
    unverified: !matches.length && incomplete,
    truncated,
    note: !matches.length && incomplete ? "Not found within scan coverage or matching budget; existence is unverified." : !/[?*]/.test(pattern) && matches.length && matches[0] !== pattern ? "Filename casing differs; use the exact on-disk spelling for Linux servers." : void 0
  };
}

// src/assetChecks.ts
var MAX_FILE_BYTES = 1024 * 1024;
var MAX_TOTAL_BYTES = 4 * MAX_FILE_BYTES;
var MAX_FILES = 64;
var MAX_PAIRS = 4096;
async function vehicleTextureDependencies(inventory, declared, isCurrent, readFile = (file, limit) => readAssetBytes(inventory.root, file, limit)) {
  const dependencies = [], notes = [];
  const files = new Set([...declared].filter((file) => inventory.files.has(file)));
  for (const file of inventory.files) {
    if (/(?:^|\/)vehicles\.meta$/i.test(file)) {
      files.add(file);
    }
  }
  const sizes = new Map(inventory.entries.map((entry) => [entry.path, entry.size]));
  let remaining = MAX_TOTAL_BYTES;
  let inspected = 0;
  for (const file of files) {
    if (!isCurrent()) {
      throw new Error("Asset scan was superseded.");
    }
    if (++inspected > MAX_FILES || remaining === 0) {
      notes.push("Vehicle dictionary checks stopped at the metadata scan limit (64 files or 4 MiB).");
      break;
    }
    if ((sizes.get(file) ?? 0) > Math.min(remaining, MAX_FILE_BYTES)) {
      notes.push(`Vehicle dictionary references in ${file} are unverified because the file exceeds the remaining scan budget or 1 MiB per-file limit.`);
      continue;
    }
    try {
      const bytes = await readFile(file, Math.min(remaining, MAX_FILE_BYTES));
      remaining -= bytes.length;
      const root = parseXml(bytes.toString("utf8"));
      const data = root.name === "CVehicleModelInfo__InitDataList" ? root.children.find((child) => child.name === "InitDatas") : void 0;
      if (!data) {
        notes.push(`Vehicle dictionary references in ${file} are unverified because the vehicle InitDatas layout was not recognized.`);
        continue;
      }
      const seen = /* @__PURE__ */ new Set();
      for (const item of data.children) {
        if (item.name !== "Item") {
          continue;
        }
        const model = item.children.find((child) => child.name === "modelName")?.text.trim();
        const dictionary = item.children.find((child) => child.name === "txdName")?.text.trim();
        if (!model || !dictionary || model.length > 256 || dictionary.length > 256) {
          continue;
        }
        const key = JSON.stringify([model.toLowerCase(), dictionary.toLowerCase()]);
        if (seen.has(key)) {
          continue;
        }
        if (dependencies.length >= MAX_PAIRS) {
          notes.push("Vehicle dictionary checks stopped after 4,096 metadata pairs.");
          return { dependencies, notes };
        }
        seen.add(key);
        dependencies.push({ metadata: file, declared: declared.has(file), model, dictionary });
      }
    } catch {
      notes.push(`Vehicle dictionary references in ${file} are unverified because the metadata could not be read as vehicle XML.`);
    }
  }
  return { dependencies, notes };
}

// src/manifestLite.ts
var MAX_LUA_TOKENS = 2e5;
var ESCAPES = { n: "\n", t: "	", r: "\r", a: "\x07", b: "\b", f: "\f", v: "\v", "\\": "\\", '"': '"', "'": "'", "\n": "\n", "\r": "\n", "\r\n": "\n", "\n\r": "\n" };
var utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function quotedString(source, start) {
  const part = /[^"'\\\r\n]+|\\(z[ \t\v\f\r\n]*|x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]+\}|\d{1,3}|\r\n|\n\r|[\s\S])|["']/y;
  part.lastIndex = start + 1;
  let end = part.lastIndex, value = "", valid = true;
  let bytes = [];
  function flushBytes() {
    if (!bytes.length) {
      return;
    }
    try {
      value += utf8.decode(Uint8Array.from(bytes));
    } catch {
      valid = false;
    }
    bytes = [];
  }
  for (let match; match = part.exec(source); ) {
    end = part.lastIndex;
    const escape = match[1];
    if (escape && (/^\d/.test(escape) || /^x[\da-fA-F]{2}$/.test(escape))) {
      const byte = escape[0] === "x" ? parseInt(escape.slice(1), 16) : Number(escape);
      if (byte > 255) {
        valid = false;
      } else {
        bytes.push(byte);
      }
      continue;
    }
    flushBytes();
    if (match[0] === source[start]) {
      return { end, value: valid ? value : void 0 };
    }
    if (escape === void 0) {
      value += match[0];
    } else if (escape.startsWith("z")) {
      continue;
    } else if (escape in ESCAPES) {
      value += ESCAPES[escape];
    } else if (escape.startsWith("u{")) {
      const point = parseInt(escape.slice(2, -1), 16);
      if (point <= 1114111) {
        value += String.fromCodePoint(point);
      } else {
        valid = false;
      }
    } else {
      valid = false;
    }
  }
  return { end };
}
function* resourceLuaTokens(source) {
  const next = /\s+|--\[(=*)\[|--[^\r\n]*|\/\*|\[(=*)\[|`[^`\r\n]*`?|[A-Za-z_]\w*|0[xX](?:[\da-fA-F]+(?:\.(?!\.)[\da-fA-F]*)?|\.[\da-fA-F]+)(?:[pP][+-]?\d+)?|(?:\d+(?:\.(?!\.)\d*)?|\.\d+)(?:[eE][+-]?\d+)?|\.\.\.|\.\.=?|<<=?|>>=?|\/\/=?|[=!<>~+*/%^&|-]=|::|[\s\S]/gy;
  const newline = /\r\n|[\r\n]/g;
  let line = 0, lineStart = 0;
  for (let match; match = next.exec(source); ) {
    const start = match.index, first = match[0], column = start - lineStart, startLine = line;
    let kind, text = first;
    if (match[1] !== void 0 || match[2] !== void 0 || first === "/*") {
      const close = first === "/*" ? "*/" : "]" + (match[1] ?? match[2]) + "]";
      const body = next.lastIndex, end2 = source.indexOf(close, body);
      next.lastIndex = end2 < 0 ? source.length : end2 + close.length;
      if (match[2] !== void 0) {
        kind = end2 < 0 ? "symbol" : "string";
        text = end2 < 0 ? source.slice(start) : source.slice(body, end2).replace(/^(?:\r\n|\n\r|[\r\n])/, "").replace(/\r\n|\n\r|\r/g, "\n");
      }
    } else if (first === '"' || first === "'") {
      const literal = quotedString(source, start);
      next.lastIndex = literal.end;
      kind = literal.value === void 0 ? "symbol" : "string";
      text = literal.value ?? source.slice(start, literal.end);
    } else if (first.startsWith("`")) {
      const closed = first.length > 1 && first.endsWith("`");
      kind = closed ? "hash" : "symbol";
      text = closed ? first.slice(1, -1) : first;
    } else if (!/^\s/.test(first) && !first.startsWith("--")) {
      kind = /^[A-Za-z_]/.test(first) ? "name" : /^\d|^\.\d/.test(first) ? "number" : "symbol";
    }
    const end = next.lastIndex;
    if (kind === void 0 || kind === "string" || end - start !== first.length) {
      const raw = source.slice(start, end);
      newline.lastIndex = 0;
      while (newline.exec(raw)) {
        line++;
        lineStart = start + newline.lastIndex;
      }
    }
    if (kind) {
      yield { kind, text, line: startLine, column, start, end };
    }
  }
}

// src/resourceLuaSources.ts
var RESOURCE_LUA_LIMITS = {
  fileBytes: 1024 * 1024,
  totalBytes: 8 * 1024 * 1024,
  files: 512,
  entries: 2e4,
  depth: 16,
  tokens: MAX_LUA_TOKENS
};
function lexResourceLua(source) {
  if (Buffer.byteLength(source) > RESOURCE_LUA_LIMITS.fileBytes) {
    throw new RangeError("Lua source exceeds the 1 MiB inspection limit.");
  }
  const tokens = [];
  for (const token of resourceLuaTokens(source)) {
    if (tokens.length === RESOURCE_LUA_LIMITS.tokens) {
      throw new RangeError("Lua source exceeds the 200,000-token inspection limit.");
    }
    tokens.push(token);
  }
  return tokens;
}
var isSymbol = (token, symbol) => token?.kind === "symbol" && token.text === symbol;
function manifestArguments(tokens, start) {
  let at = start;
  const wrapped = isSymbol(tokens[at], "(");
  if (wrapped) {
    at++;
  }
  const table = isSymbol(tokens[at], "{");
  if (table) {
    at++;
  }
  const values = [];
  let computed = false;
  if (wrapped || table) {
    const close = table ? "}" : ")";
    let element = at, depth = 0, blocks = 0;
    for (; at < tokens.length; at++) {
      const token = tokens[at];
      if (depth === 0 && blocks === 0 && (isSymbol(token, ",") || isSymbol(token, ";") || isSymbol(token, close))) {
        if (at === element + 1 && tokens[element].kind === "string") {
          values.push(tokens[element]);
        } else if (at !== element) {
          computed = true;
        }
        element = at + 1;
        if (isSymbol(token, close)) {
          break;
        }
      } else if (token.kind === "symbol") {
        if (["(", "{", "["].includes(token.text)) {
          depth++;
        } else if ([")", "}", "]"].includes(token.text) && --depth < 0) {
          break;
        }
      } else if (token.kind === "name") {
        if (["function", "if", "do", "repeat"].includes(token.text)) {
          blocks++;
        } else if (["end", "until"].includes(token.text) && blocks) {
          blocks--;
        }
      }
    }
    if (!isSymbol(tokens[at], close)) {
      return { values: [], computed: true, end: at };
    }
    at++;
    if (wrapped && table) {
      if (!isSymbol(tokens[at], ")")) {
        return { values: [], computed: true, end: at };
      }
      at++;
    }
  } else if (tokens[at]?.kind === "string") {
    values.push(tokens[at++]);
  } else {
    computed = true;
  }
  if (isSymbol(tokens[at], "..")) {
    return { values: [], computed: true, end: at };
  }
  return { values, computed, end: at };
}

// src/assetCiSources.ts
var import_node_crypto = require("node:crypto");
var fs2 = __toESM(require("node:fs/promises"));
var path2 = __toESM(require("node:path"));

// src/gitReader.ts
var import_node_child_process = require("node:child_process");
var METADATA_LIMIT = 64 * 1024;
var objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
function gitReader(executable, dir) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" };
  for (const key of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) {
    delete env[key];
  }
  return (args, maxBuffer = METADATA_LIMIT, quietMissing = false, input) => new Promise((resolve, reject) => {
    const child = (0, import_node_child_process.execFile)(
      executable,
      ["--literal-pathspecs", "-C", dir, ...args],
      { env, windowsHide: true, encoding: "buffer", maxBuffer, timeout: 3e4 },
      (error, stdout, stderr) => {
        if (!error) {
          resolve(stdout);
          return;
        }
        if (quietMissing && error.code === 1 && !stderr.length) {
          resolve(Buffer.alloc(0));
          return;
        }
        const reason = error.code === "ENOENT" ? "The Git executable could not be found." : stderr.toString("utf8", 0, 2048).trim() || (error.killed ? "Git timed out." : error.message.slice(0, 2048));
        reject(new Error(reason));
      }
    );
    child.stdin?.on("error", () => {
    });
    child.stdin?.end(input);
  });
}

// src/assetCiSources.ts
var MiB = 1024 * 1024;
var MAX_TREE_ENTRIES = 1e5;
var MAX_LIST_BYTES = 16 * MiB;
var MAX_BLOB_BYTES = 64 * MiB;
var MAX_GIT_BYTES = 512 * MiB;
var MAX_MANIFEST_BYTES = MiB;
var manifestName = (name) => name === "fxmanifest.lua" || name === "__resource.lua";
var excludedDirectory = (name) => name.startsWith(".") || ["node_modules", "vendor"].includes(name.toLowerCase());
var parent = (filename) => filename.slice(0, Math.max(filename.lastIndexOf("/"), 0));
function groupResources(entries, rootId) {
  const resources = /* @__PURE__ */ new Map();
  for (const entry of entries.values()) {
    const name = path2.posix.basename(entry.path);
    if (entry.kind === "submodule") {
      throw new Error(`Resource discovery cannot inspect submodule ${entry.path}. Run the checker in that repository.`);
    }
    if (!manifestName(name) || entry.kind === "directory") {
      continue;
    }
    if (entry.kind !== "file") {
      throw new Error(`Resource manifest ${entry.path} is not a regular file.`);
    }
    const folder = parent(entry.path);
    if (resources.has(folder) && name !== "fxmanifest.lua") {
      continue;
    }
    resources.set(folder, {
      folder,
      manifest: name,
      treeId: folder ? entries.get(folder)?.id : rootId,
      files: /* @__PURE__ */ new Map(),
      directories: /* @__PURE__ */ new Set([""]),
      excluded: [],
      unsupported: []
    });
  }
  for (const entry of entries.values()) {
    let directory = parent(entry.path);
    while (!resources.has(directory) && directory) {
      directory = parent(directory);
    }
    const resource = resources.get(directory);
    if (!resource) {
      continue;
    }
    const name = directory ? entry.path.slice(directory.length + 1) : entry.path;
    if (entry.kind === "file") {
      resource.files.set(name, entry);
    } else if (entry.kind === "directory" && !resources.has(entry.path)) {
      resource.directories.add(name);
    } else if (entry.kind === "excluded" || resources.has(entry.path)) {
      resource.excluded.push(name);
    } else {
      resource.unsupported.push(name);
    }
  }
  return resources;
}
function nulRecords(bytes) {
  if (!bytes.length) {
    return [];
  }
  if (bytes[bytes.length - 1] !== 0) {
    throw new Error("Git returned an incomplete path listing.");
  }
  const records = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, -1)).split("\0");
  if (records.length > MAX_TREE_ENTRIES) {
    throw new Error("Repository discovery exceeds 100,000 entries.");
  }
  return records;
}
async function commitId(git, revision) {
  if (!revision || revision.length > 1024 || revision.includes("\0")) {
    throw new Error("Choose a valid Git revision.");
  }
  try {
    const id = (await git(["rev-parse", "--verify", "--end-of-options", revision + "^{commit}"])).toString().trim();
    if (objectId.test(id)) {
      return id;
    }
  } catch {
  }
  throw new Error(`Git revision ${revision} is unavailable. Fetch the requested commit and its trees and blobs before running the check.`);
}
function gitBlobs(git) {
  const headers = /* @__PURE__ */ new Map();
  let remaining = MAX_GIT_BYTES;
  async function batch(files) {
    let bytes = 0;
    for (const file of files) {
      const size = file.size;
      if (!Number.isSafeInteger(size) || size < 0 || size > MAX_BLOB_BYTES) {
        throw new Error(`Cannot inspect ${file.path}. Its Git blob is missing or exceeds 64 MiB.`);
      }
      bytes += size;
    }
    if (bytes > remaining) {
      throw new Error("The comparison exceeds the 512 MiB total Git blob read limit.");
    }
    remaining -= bytes;
    const objects = await git(
      ["cat-file", "--batch"],
      bytes + files.length * 128,
      false,
      files.map((file) => file.id + "\n").join("")
    );
    const result = [];
    let offset = 0;
    for (const file of files) {
      const newline = objects.indexOf(10, offset);
      if (newline < offset || objects.toString("ascii", offset, newline) !== `${file.id} blob ${file.size}`) {
        throw new Error(`Git could not read the recorded blob for ${file.path}. Fetch the complete objects for both revisions.`);
      }
      offset = newline + 1;
      result.push(objects.subarray(offset, offset + file.size));
      offset += file.size;
      if (objects[offset++] !== 10) {
        throw new Error(`Git returned an incomplete blob for ${file.path}.`);
      }
    }
    if (offset !== objects.length) {
      throw new Error("Git returned unexpected batch data.");
    }
    return result;
  }
  async function prepareHeaders(files) {
    let pending = [], size = 0;
    async function flush() {
      const result = await batch(pending);
      result.forEach((value, i) => headers.set(pending[i].id, Buffer.from(value.subarray(0, 160))));
      pending = [];
      size = 0;
    }
    for (const file of new Map(files.map((file2) => [file2.id, file2])).values()) {
      if (headers.has(file.id)) {
        continue;
      }
      if (pending.length && (size + file.size > 4 * MiB || pending.length >= 512)) {
        await flush();
      }
      pending.push(file);
      size += file.size;
    }
    if (pending.length) {
      await flush();
    }
  }
  async function read(file, limit, headerOnly = false) {
    if (!headerOnly && file.size > limit) {
      throw new Error(`${file.path} exceeds the ${limit}-byte read limit.`);
    }
    const cached = headers.get(file.id);
    const wanted = Math.min(file.size, limit);
    if (cached && cached.length >= wanted) {
      return cached.subarray(0, wanted);
    }
    const [bytes] = await batch([file]);
    return bytes.subarray(0, wanted);
  }
  return { read, prepareHeaders };
}
async function gitSnapshot(git, blobs, revision) {
  const commit = await commitId(git, revision);
  const listing = await git(["ls-tree", "-r", "-t", "-l", "-z", commit], MAX_LIST_BYTES);
  const entries = /* @__PURE__ */ new Map();
  for (const record of nulRecords(listing)) {
    const tab = record.indexOf("	");
    const [mode, type, id, size] = record.slice(0, tab).split(/\s+/);
    if (tab < 0 || !objectId.test(id)) {
      throw new Error("Git returned invalid tree metadata.");
    }
    const filename = record.slice(tab + 1), parts = filename.split("/");
    if (parts.slice(0, -1).some(excludedDirectory)) {
      continue;
    }
    const kind = type === "tree" ? excludedDirectory(parts.at(-1)) ? "excluded" : "directory" : mode === "160000" ? "submodule" : mode === "120000" ? "link" : /^100[0-7]{3}$/.test(mode) && type === "blob" ? "file" : void 0;
    if (!kind || parts.length > 64 || parts.some((part) => !part || part === "." || part === "..")) {
      throw new Error(`Unsupported Git tree entry at ${filename}.`);
    }
    entries.set(filename, { path: filename, id, size: Number(size), kind });
  }
  return { revision: commit, resources: groupResources(entries, commit), ...blobs, size: async (file) => {
    if (!Number.isSafeInteger(file.size) || file.size < 0) {
      throw new Error(`Missing Git blob for ${file.path}. Fetch the complete repository objects.`);
    }
    return file.size;
  } };
}
async function workSnapshot(git, root) {
  const index = nulRecords(await git(["ls-files", "-t", "--stage", "-z"], MAX_LIST_BYTES));
  if (index.some((record) => record.startsWith("S "))) {
    throw new Error("The saved working tree is sparse. Supply --head HEAD to compare complete Git trees, or populate the working tree.");
  }
  if (index.some((record) => record.startsWith("H 160000 "))) {
    throw new Error("The working tree contains a submodule. Run the checker in its resource repository.");
  }
  const entries = /* @__PURE__ */ new Map();
  async function visit(relative2, depth) {
    const filename = path2.join(root, relative2);
    const directory = await fs2.realpath(filename);
    if (!assetContained(root, directory) || directory !== filename) {
      throw new Error(`Directory changed during discovery: ${relative2}.`);
    }
    for await (const child of await fs2.opendir(directory)) {
      if (child.name === ".git") {
        continue;
      }
      const name = relative2 ? `${relative2}/${child.name}` : child.name;
      const kind = child.isDirectory() ? excludedDirectory(child.name) ? "excluded" : "directory" : child.isFile() ? "file" : "link";
      entries.set(name, { path: name, kind });
      if (entries.size > MAX_TREE_ENTRIES || depth > 64) {
        throw new Error("Saved resource discovery exceeds 100,000 entries or 64 directory levels.");
      }
      if (kind === "directory") {
        await visit(name, depth + 1);
      }
    }
  }
  await visit("", 0);
  return {
    revision: "working tree",
    resources: groupResources(entries),
    prepareHeaders: async () => {
    },
    size: async (file) => {
      const filename = path2.join(root, file.path);
      if (await fs2.realpath(filename) !== filename) {
        throw new Error(`File changed during discovery: ${file.path}.`);
      }
      const stat2 = await fs2.lstat(filename);
      if (!stat2.isFile()) {
        throw new Error(`Expected a regular file at ${file.path}.`);
      }
      return stat2.size;
    },
    read: (file, limit, headerOnly) => readAssetBytes(root, file.path, limit, headerOnly)
  };
}
async function readAssetCiSnapshots(directory, base, head) {
  const root = await fs2.realpath(directory), run = gitReader("git", root);
  const git = (args, ...options) => run(["--no-pager", "--no-replace-objects", "-c", "core.fsmonitor=false", ...args], ...options);
  const top = (await git(["rev-parse", "--is-inside-work-tree", "--show-prefix"])).toString();
  if (top !== "true\n\n") {
    throw new Error("--root must be the top directory of a Git working tree.");
  }
  const blobs = gitBlobs(git);
  const before = await gitSnapshot(git, blobs, base);
  const after = head === void 0 ? await workSnapshot(git, root) : await gitSnapshot(git, blobs, head);
  return { before, after };
}
function blobId(bytes, revision) {
  return (0, import_node_crypto.createHash)(revision.length === 64 ? "sha256" : "sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}
async function previousAssetCiPaths(previous, current, after, base) {
  const prior = /* @__PURE__ */ new Map(), next = /* @__PURE__ */ new Map();
  const sizes = /* @__PURE__ */ new Set();
  for (const [file, entry] of previous.files) {
    if (current.files.has(file)) {
      continue;
    }
    prior.set(entry.id, prior.has(entry.id) ? null : file);
    sizes.add(entry.size);
  }
  const paths = /* @__PURE__ */ new Map();
  if (!prior.size) {
    return paths;
  }
  let remaining = 8 * MiB;
  for (const [file, entry] of current.files) {
    if (previous.files.has(file)) {
      continue;
    }
    let id = entry.id;
    if (!id) {
      const size = await after.size(entry);
      if (!sizes.has(size) || size > MAX_MANIFEST_BYTES || size > remaining) {
        continue;
      }
      id = blobId(await after.read(entry, size), base);
      remaining -= size;
    }
    if (prior.get(id)) {
      next.set(id, next.has(id) ? null : file);
    }
  }
  for (const [id, file] of next) {
    if (file) {
      paths.set(file, prior.get(id));
    }
  }
  return paths;
}
async function matchAssetCiResources(before, after) {
  const pairs = /* @__PURE__ */ new Map();
  let removed = [...before.resources.values()].filter((resource) => !after.resources.has(resource.folder));
  let added = [...after.resources.values()].filter((resource) => !before.resources.has(resource.folder));
  for (const [folder, resource] of before.resources) {
    if (after.resources.has(folder)) {
      pairs.set(folder, resource);
    }
  }
  if (!removed.length || !added.length) {
    return pairs;
  }
  const trees = /* @__PURE__ */ new Map();
  for (const resource of removed) {
    if (!resource.treeId) {
      continue;
    }
    if (!trees.has(resource.treeId)) {
      trees.set(resource.treeId, []);
    }
    trees.get(resource.treeId).push(resource);
  }
  for (const resource of added) {
    const old = resource.treeId && trees.get(resource.treeId)?.pop();
    if (old) {
      pairs.set(resource.folder, old);
    }
  }
  const matched = new Set(pairs.values());
  removed = removed.filter((resource) => !matched.has(resource));
  added = added.filter((resource) => !pairs.has(resource.folder));
  if (!removed.length || !added.length) {
    return pairs;
  }
  const prior = /* @__PURE__ */ new Map(), next = /* @__PURE__ */ new Map();
  function evidence(map, key, resource) {
    map.set(key, map.has(key) && map.get(key) !== resource ? null : resource);
  }
  for (const resource of removed) {
    for (const [file, entry] of resource.files) {
      evidence(prior, file + "\0" + entry.id, resource);
    }
  }
  const paths = new Set(removed.flatMap((resource) => [...resource.files.keys()]));
  let budget = 32 * MiB;
  for (const resource of added) {
    const files = [resource.manifest, ...[...resource.files.keys()].filter((file) => file !== resource.manifest).sort()];
    for (const file of files) {
      if (!paths.has(file)) {
        continue;
      }
      const entry = resource.files.get(file);
      let id = entry.id;
      if (!id) {
        const size = await after.size(entry);
        if (size > MAX_MANIFEST_BYTES || size > budget) {
          continue;
        }
        const bytes = await after.read(entry, size);
        budget -= size;
        id = blobId(bytes, before.revision);
        if (!prior.has(file + "\0" + id) && manifestName(file)) {
          const lf = Buffer.from(bytes.toString("utf8").replace(/\r\n/g, "\n"));
          id = blobId(lf, before.revision);
        }
      }
      evidence(next, file + "\0" + id, resource);
    }
  }
  const predecessors = /* @__PURE__ */ new Map(), successors = /* @__PURE__ */ new Map();
  for (const [key, newRoot] of next) {
    const oldRoot = prior.get(key);
    if (!oldRoot || !newRoot) {
      continue;
    }
    if (!predecessors.has(newRoot)) {
      predecessors.set(newRoot, /* @__PURE__ */ new Set());
    }
    if (!successors.has(oldRoot)) {
      successors.set(oldRoot, /* @__PURE__ */ new Set());
    }
    predecessors.get(newRoot).add(oldRoot);
    successors.get(oldRoot).add(newRoot);
  }
  for (const [newRoot, candidates] of predecessors) {
    const [oldRoot] = candidates;
    if (candidates.size === 1 && successors.get(oldRoot)?.size === 1) {
      pairs.set(newRoot.folder, oldRoot);
    }
  }
  return pairs;
}

// src/assetCiScan.ts
var editions = ["enhanced", "legacy"];
var directives = /* @__PURE__ */ new Set([
  "file",
  "files",
  "client_script",
  "client_scripts",
  "server_script",
  "server_scripts",
  "shared_script",
  "shared_scripts",
  "ui_page",
  "loadscreen",
  "data_file",
  "map"
]);
var blobPointer = Buffer.from("version https://git-lfs.github.com/spec/v1");
function manifestDeclarations(source, manifest) {
  const tokens = lexResourceLua(source), declarations = [];
  let block = 0, depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], previous = tokens[i - 1];
    if (token.kind === "symbol") {
      if (["(", "{", "["].includes(token.text)) {
        depth++;
      }
      if ([")", "}", "]"].includes(token.text)) {
        depth = Math.max(0, depth - 1);
      }
      continue;
    }
    if (token.kind !== "name") {
      continue;
    }
    if (["function", "if", "do", "repeat"].includes(token.text)) {
      block++;
      continue;
    }
    if (["end", "until"].includes(token.text)) {
      block = Math.max(0, block - 1);
      continue;
    }
    if (block || depth || !directives.has(token.text)) {
      continue;
    }
    if (previous?.kind === "symbol" && ![")", "}", "]", ";"].includes(previous.text) || previous?.kind === "name" && ["local", "return", "and", "or", "not"].includes(previous.text)) {
      continue;
    }
    const first = manifestArguments(tokens, i + 1);
    let paths = first.values, dataType, end = first.end;
    if (token.text === "data_file") {
      const type = tokens[i + (tokens[i + 1]?.text === "(" && tokens[i + 1]?.kind === "symbol" ? 2 : 1)];
      if (!type || type !== paths[0]) {
        continue;
      }
      dataType = type.text;
      paths = paths.slice(1);
      if (!paths.length && !first.computed) {
        const second = manifestArguments(tokens, first.end);
        paths = second.values;
        end = second.end;
      }
    }
    for (const literal of paths) {
      if (literal.text.length > 4096 || declarations.length >= 1e3) {
        throw new Error("Manifest exceeds 1,000 literal paths or 4,096 characters per path.");
      }
      const start = { line: literal.line, character: literal.column };
      declarations.push({ kind: token.text, dataType, value: literal.text, location: { uri: manifest, range: { start, end: start } } });
    }
    i = Math.max(i, end - 1);
  }
  return declarations;
}
var repoPath = (resource, relative2) => resource.folder ? `${resource.folder}/${relative2}` : relative2;
function assetProblem(file, message) {
  if (message.startsWith(`Duplicate streamed asset name: ${file} (`)) {
    return "duplicate name";
  }
  for (const prefix of [file + ": ", `Could not inspect ${file}: `]) {
    if (message.startsWith(prefix)) {
      return message.slice(prefix.length);
    }
  }
  return message;
}
async function scanAssetCiResource(snapshot, resource, previousPaths) {
  const inventory = newAssetInventory(resource.folder, { stream: "absent", stream_enhanced: "absent" });
  if (resource.files.size > MAX_INVENTORY_FILES || resource.files.size + resource.directories.size > 2e4) {
    throw new Error("Resource exceeds the 5,000-file or 20,000-entry inventory limit.");
  }
  if (resource.unsupported.length) {
    throw new Error(`Cannot inspect symbolic link or special file ${resource.unsupported[0]}.`);
  }
  inventory.skippedDirectories = resource.excluded;
  inventory.directories = resource.directories;
  for (const dir of resource.directories) {
    if (dir.split("/").length > 21) {
      throw new Error("Resource exceeds the inventory depth limit.");
    }
    const folder = streamFolderOf(dir);
    if (folder && !dir.includes("/")) {
      inventory.streamDirectories[folder] = "present";
    }
  }
  const files = [...resource.files.keys()].sort();
  inventory.files = new Set(files);
  const types = files.map((file) => assetFileType(file));
  const needsHeader = (extension) => extension === ".dat" || extension === ".dds" || extension.startsWith(".y") && extension !== ".ymf.xml";
  await snapshot.prepareHeaders(files.flatMap((file, i) => types[i] && needsHeader(types[i].extension) ? [resource.files.get(file)] : []));
  async function read(file, limit, headerOnly = false) {
    const entry = resource.files.get(file);
    const bytes = await snapshot.read(entry, headerOnly ? Math.max(limit, blobPointer.length) : limit, headerOnly);
    if (bytes.subarray(0, blobPointer.length).equals(blobPointer)) {
      throw new Error(`${entry.path} contains a Git LFS pointer. The asset bytes are required for inspection.`);
    }
    return headerOnly ? bytes.subarray(0, limit) : bytes;
  }
  for (let i = 0; i < files.length; i++) {
    const type = types[i];
    if (!type) {
      continue;
    }
    const file = files[i], size = await snapshot.size(resource.files.get(file));
    const header = needsHeader(type.extension) ? await read(file, type.extension === ".dat" ? 8 : 160, true) : void 0;
    try {
      await inspectInventoryFile(inventory, file, size, type, async (length) => header.subarray(0, length));
    } catch (error) {
      inventory.issues.push({ severity: "warning", path: file, message: `Could not inspect ${file}: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
  finishAssetInventory(inventory);
  const source = await read(resource.manifest, MAX_MANIFEST_BYTES);
  const declarations = manifestDeclarations(new TextDecoder("utf-8", { fatal: true }).decode(source), resource.manifest);
  const result = { enhanced: /* @__PURE__ */ new Map(), legacy: /* @__PURE__ */ new Map() };
  const vehicleFiles = /* @__PURE__ */ new Map();
  for (const declaration of declarations) {
    const target = declarationTargets(declaration, inventory), line = declaration.location.range.start.line + 1;
    if (target.truncated || target.unverified) {
      throw new Error(`${resource.manifest} line ${line}: could not fully check ${declaration.value} within inventory coverage.`);
    }
    if (target.missing) {
      const warning = { path: repoPath(resource, resource.manifest), line, message: `Missing manifest target: ${declaration.value}` };
      for (const edition of editions) {
        result[edition].set(JSON.stringify(["manifest", declaration.dataType ?? declaration.kind.replace(/s$/, ""), declaration.value]), warning);
      }
    }
    if (declaration.dataType === "VEHICLE_METADATA_FILE") {
      for (const file of target.matches) {
        if (!vehicleFiles.has(file)) {
          vehicleFiles.set(file, line);
        }
      }
    }
  }
  const streamed = streamFiles(inventory);
  const hasVehicles = Object.values(streamed).some((folder) => [...folder.keys()].some((name) => name.endsWith(".yft")));
  if (hasVehicles && vehicleFiles.size && resource.excluded.some((dir) => streamFolderOf(dir))) {
    throw new Error("An excluded stream subdirectory prevents a complete vehicle dictionary check.");
  }
  const declaredFiles = new Set(vehicleFiles.keys());
  const vehicles = hasVehicles && declaredFiles.size ? await vehicleTextureDependencies({ ...inventory, files: declaredFiles }, declaredFiles, () => true, read) : { dependencies: [], notes: [] };
  if (vehicles.notes.length) {
    throw new Error(vehicles.notes[0]);
  }
  for (const edition of editions) {
    const projection = editionInventory(inventory, edition, streamed, vehicles);
    const byId = new Map(projection.entries.map((entry) => [entry.id, entry.path]));
    for (const issue of projection.issues) {
      if (issue.severity !== "warning") {
        continue;
      }
      if (issue.vehicle) {
        const { metadata, model, dictionary } = issue.vehicle;
        result[edition].set(JSON.stringify(["vehicle", previousPaths?.get(metadata) ?? metadata, model.toLowerCase(), dictionary.toLowerCase()]), {
          path: repoPath(resource, resource.manifest),
          line: vehicleFiles.get(metadata),
          message: issue.message
        });
      } else {
        const file = issue.path ?? (issue.assetId && byId.get(issue.assetId)) ?? resource.manifest;
        const problem = assetProblem(file, issue.message);
        result[edition].set(JSON.stringify(["asset", previousPaths?.get(file) ?? file, problem]), { path: repoPath(resource, file), message: issue.message });
      }
    }
  }
  return result;
}

// src/assetCi.ts
var messageOf = (error) => error instanceof Error ? error.message : String(error);
var emptyReport = (base, head) => ({
  base,
  head,
  resources: { compared: 0, added: [], deleted: [], renamed: [] },
  editions: { enhanced: [], legacy: [] },
  errors: []
});
async function compareAssetCi(options) {
  const report = emptyReport(options.base, options.head ?? "working tree");
  try {
    const { before, after } = await readAssetCiSnapshots(options.root, options.base, options.head);
    report.base = before.revision;
    report.head = after.revision;
    const pairs = await matchAssetCiResources(before, after);
    const retained = new Set(pairs.values());
    report.resources.deleted = [...before.resources.values()].filter((resource) => !retained.has(resource)).map((resource) => resource.folder || ".").sort();
    for (const folder of [...after.resources.keys()].sort()) {
      const current = after.resources.get(folder), previous = pairs.get(folder);
      if (!previous) {
        report.resources.added.push(folder || ".");
      } else if (previous.folder !== folder) {
        report.resources.renamed.push({ from: previous.folder || ".", to: folder || "." });
      }
      if (previous?.treeId && previous.treeId === current.treeId) {
        continue;
      }
      report.resources.compared++;
      let side = "baseline";
      try {
        const prior = previous ? await scanAssetCiResource(before, previous) : void 0;
        side = "head";
        const previousPaths = previous ? await previousAssetCiPaths(previous, current, after, before.revision) : void 0;
        const latest = await scanAssetCiResource(after, current, previousPaths);
        for (const edition of editions) {
          for (const [key, finding] of latest[edition]) {
            if (!prior?.[edition].has(key)) {
              report.editions[edition].push(finding);
            }
          }
        }
      } catch (error) {
        report.errors.push({ path: repoPath(current, current.manifest), message: `Incomplete ${side} scan for ${folder || "."}: ${messageOf(error)}` });
      }
    }
  } catch (error) {
    report.errors.push({ message: messageOf(error) });
  }
  return report;
}
function commandData(value) {
  return value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A").replace(/[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
}
function commandProperty(value) {
  return commandData(value).replaceAll(":", "%3A").replaceAll(",", "%2C");
}
function singleLine(value) {
  return value.replace(/[\x00-\x1f\x7f]/g, (c) => c === "\n" ? "\\n" : c === "\r" ? "\\r" : `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
}
function diagnostic(format, level, title, message, file, line) {
  if (format === "github") {
    const properties = [`title=${commandProperty(title)}`];
    if (file) {
      properties.push(`file=${commandProperty(file)}`);
    }
    if (line !== void 0) {
      properties.push(`line=${line}`);
    }
    return `::${level} ${properties.join(",")}::${commandData(message)}`;
  }
  const location = file ? `${singleLine(file)}${line === void 0 ? "" : ":" + line} ` : "";
  return `${location}[${title}] ${singleLine(message)}`;
}
function formatAssetCiReport(report, format) {
  if (format === "json") {
    return JSON.stringify(report, null, 2);
  }
  const lines = [];
  for (const edition of editions) {
    const title = edition === "enhanced" ? "Enhanced" : "Legacy";
    const warnings = report.editions[edition];
    lines.push(`${title}: ${warnings.length} new actionable warning${warnings.length === 1 ? "" : "s"}`);
    for (const warning of warnings) {
      lines.push(diagnostic(format, "warning", title, warning.message, warning.path, warning.line));
    }
  }
  for (const error of report.errors) {
    lines.push(diagnostic(format, "error", "Asset scan", error.message, error.path));
  }
  return lines.join("\n");
}
var usage = "Usage: node assetCi.js --base <git revision> [--head <git revision>] [--root <repository root>] [--format text|github|json]\nOmit --head to check saved files. Exit 0 for clean, 1 for new warnings and 2 for an incomplete scan or invalid arguments.";
async function runAssetCiCli(args, write = console.log) {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    write(usage);
    return 0;
  }
  const options = /* @__PURE__ */ new Map();
  let format = "text";
  try {
    for (let i = 0; i < args.length; i += 2) {
      const key = args[i], value = args[i + 1];
      if (!["--root", "--base", "--head", "--format"].includes(key) || !value || value.startsWith("--") || options.has(key)) {
        throw new Error(usage);
      }
      options.set(key, value);
      if (key === "--format") {
        if (value !== "text" && value !== "github" && value !== "json") {
          throw new Error(usage);
        }
        format = value;
      }
    }
    const base = options.get("--base");
    if (!base) {
      throw new Error(usage);
    }
    const report = await compareAssetCi({ root: options.get("--root") ?? ".", base, head: options.get("--head") });
    write(formatAssetCiReport(report, format));
    return report.errors.length ? 2 : editions.some((edition) => report.editions[edition].length) ? 1 : 0;
  } catch (error) {
    const report = emptyReport(options.get("--base") ?? "", options.get("--head") ?? "working tree");
    report.errors.push({ message: messageOf(error) });
    write(formatAssetCiReport(report, format));
    return 2;
  }
}
if (require.main === module) {
  void runAssetCiCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  compareAssetCi,
  formatAssetCiReport,
  runAssetCiCli
});
