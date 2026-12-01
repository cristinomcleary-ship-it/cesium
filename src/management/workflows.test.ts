import test from 'node:test';
import assert from 'node:assert/strict';
import {taskInPeriod,workPeriodRange} from './workflows.ts';
import type {ManagementRecord} from '../managementTypes.ts';
const task=(id:string,extra:Record<string,unknown>={}):ManagementRecord=>({id,projectId:'test',revision:3,name:id,status:'published',createdAt:'2026-10-08T00:00:00Z',updatedAt:'2026-10-08T00:00:00Z',createdBy:'u',planStart:'2026-10-07',planEnd:'2026-10-09',...extra});
test('work weeks use Monday and cross month/year without mutating dates',()=>{assert.deepEqual(workPeriodRange('2026-12-31','this-week'),['2026-12-28','2027-01-03']);assert.deepEqual(workPeriodRange('2026-12-31','next-week'),['2027-01-04','2027-01-10']);});
test('overdue excludes completed and upcoming includes only actual near due dates',()=>{assert.equal(taskInPeriod(task('t',{planEnd:'2026-10-07'}),'2026-10-08','overdue'),true);assert.equal(taskInPeriod(task('t',{planEnd:'2026-10-07',status:'completed'}),'2026-10-08','overdue'),false);assert.equal(taskInPeriod(task('t'),'2026-10-08','today'),true);assert.equal(taskInPeriod(task('t',{planEnd:'2026-10-16'}),'2026-10-08','upcoming'),false);assert.equal(taskInPeriod(task('t',{planEnd:undefined,planStart:undefined}),'2026-10-08','today'),false);});
