#!/usr/bin/env node
/**
 * Sets the app version from `main`: 0.2.<number of commits>. Every merge into main is one commit more, so every
 * build has a higher version than the one before it, whoever builds it (CI or a computer of the team).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const count = Number(execFileSync('git', ['rev-list', '--count', 'HEAD'], { encoding: 'utf8' }).trim());
if (!Number.isFinite(count) || count < 1) throw new Error('no git history: cannot number the version');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
pkg.version = `0.2.${count}`;
writeFileSync('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
console.log(`version ${pkg.version}`);
