// lib/roster.js — 双轨零白名单自动发现：BepInEx 活跃仓 / 官方工坊 Mod / ModShared / 套件自写图标
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { readJson, parseCsproj, asciiSort, dirExists } = require('./fs_helpers.js');

const DEFAULT_CFG = {
  archived: [],
  workshopRepo: 'survivallog-workshop-mods',
  sharedContracts: ['suite/tools/gamekb/modshared-contract.json'],
};

function fileExists(p) {
  if (!p) return false;
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function loadRosterCfg(absRoot, rosterCfgPath) {
  const candidates = [];
  if (rosterCfgPath) {
    candidates.push(path.resolve(rosterCfgPath));
  } else {
    candidates.push(path.join(absRoot, 'suite', 'tools', 'gamekb', 'suite-roster.json'));
    candidates.push(path.join(__dirname, '..', 'suite-roster.json'));
  }
  for (const p of candidates) {
    if (fileExists(p)) {
      const raw = readJson(p);
      return {
        archived: Array.isArray(raw.archived) ? raw.archived : [],
        workshopRepo: typeof raw.workshopRepo === 'string' && raw.workshopRepo ? raw.workshopRepo : DEFAULT_CFG.workshopRepo,
        sharedContracts: Array.isArray(raw.sharedContracts) && raw.sharedContracts.length
          ? raw.sharedContracts
          : DEFAULT_CFG.sharedContracts,
      };
    }
  }
  return { ...DEFAULT_CFG };
}

function isContractArchived(contractPath) {
  if (!fileExists(contractPath)) return false;
  try {
    const obj = readJson(contractPath);
    return obj && obj.modScope === 'archived';
  } catch {
    return false;
  }
}

function listSubdirs(dir) {
  if (!dirExists(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((ent) => ent.isDirectory())
    .map((ent) => ent.name)
    .sort(asciiSort);
}

function discoverRoster(workspaceRoot, rosterCfgPath) {
  const absRoot = path.resolve(workspaceRoot);
  const cfg = loadRosterCfg(absRoot, rosterCfgPath);

  const excludedDirs = new Set([
    'suite',
    'survivallog-skills',
    cfg.workshopRepo,
    ...cfg.archived,
  ].map((s) => String(s).toLowerCase()));

  const bepinex = [];
  const consumers = [];
  const modIcons = new Set();

  for (const name of listSubdirs(absRoot)) {
    if (excludedDirs.has(name.toLowerCase())) continue;
    const repoDir = path.join(absRoot, name);
    const projDir = path.join(repoDir, `SurvivalLog.${name}`);
    const csprojPath = path.join(projDir, `SurvivalLog.${name}.csproj`);
    if (!fileExists(csprojPath)) continue;

    const contractPath = path.join(projDir, 'game-contract.json');
    if (isContractArchived(contractPath)) continue;

    const testsCandidate = path.join(repoDir, `SurvivalLog.${name}.Tests`, `SurvivalLog.${name}.Tests.csproj`);
    const testsCsprojPath = fileExists(testsCandidate) ? testsCandidate : null;
    const releaseDir = path.join(repoDir, 'release');
    const binDllPath = path.join(projDir, 'bin', 'Release', `SurvivalLog.${name}.dll`);
    const csprojInfo = parseCsproj(csprojPath);

    if (csprojInfo.usesModShared === true) consumers.push(name);
    for (const png of csprojInfo.embeddedResourcePngs || []) {
      modIcons.add(path.basename(png).toLowerCase());
    }

    bepinex.push({
      name,
      modKind: 'bepinex',
      repoDir,
      projDir,
      csprojPath,
      testsCsprojPath,
      contractPath,
      releaseDir,
      binDllPath,
      csprojInfo,
    });
  }

  consumers.sort(asciiSort);

  const workshop = [];
  const wsRepoDir = path.join(absRoot, cfg.workshopRepo);
  const wsModsDir = path.join(wsRepoDir, 'mods');
  for (const slug of listSubdirs(wsModsDir)) {
    const modDir = path.join(wsModsDir, slug);
    const modJsonPath = path.join(modDir, 'mod.json');
    if (!fileExists(modJsonPath)) continue;

    const contractPath = path.join(wsRepoDir, 'contracts', `${slug}.game-contract.json`);
    if (isContractArchived(contractPath)) continue;

    const testCandidate = path.join(wsRepoDir, 'tests', slug, 'run.py');
    const testScriptPath = fileExists(testCandidate) ? testCandidate : null;

    workshop.push({
      name: slug,
      modKind: 'workshop',
      repoDir: wsRepoDir,
      modDir,
      modJsonPath,
      contractPath,
      testScriptPath,
    });
  }

  const sharedRel = cfg.sharedContracts[0] || DEFAULT_CFG.sharedContracts[0];
  const modShared = {
    name: 'ModShared',
    modKind: 'shared',
    srcDir: path.join(absRoot, 'suite', 'ModShared'),
    contractPath: path.resolve(absRoot, sharedRel),
    consumers,
  };

  return { bepinex, workshop, modShared, modIcons };
}

module.exports = { discoverRoster };
