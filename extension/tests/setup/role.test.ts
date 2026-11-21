import { describe, expect, it } from 'vitest';
import type { OriginEntry, Permissions } from 'ct-utils';
import { roleOf } from '@/setup/role';
import { isOperator } from '@/setup/provision/operator';

const ids = { settings: 1, guests: 3 };
const perms = (o: Partial<Permissions> = {}): Permissions => ({
    view: true, 'create custom category': false, 'view custom category': [], 'edit custom category': [],
    'delete custom category': [], 'view custom data': [], 'create custom data': [], 'edit custom data': [],
    'delete custom data': [], ...o,
});

describe('roleOf', () => {
    it('admin: edit custom data on settings', () => {
        expect(roleOf(perms({ 'edit custom data': [1, 3], 'create custom data': [3] }), ids)).toBe('admin');
    });
    it('manager: create custom data on guests only', () => {
        expect(roleOf(perms({ 'create custom data': [3], 'edit custom data': [3] }), ids)).toBe('manager');
    });
    it('none without those rights', () => {
        expect(roleOf(perms({ 'view custom data': [1, 3] }), ids)).toBe('none');
    });
    it('none when view is false', () => {
        expect(roleOf(perms({ view: false, 'edit custom data': [1] }), ids)).toBe('none');
    });
});

describe('isOperator', () => {
    const sa: OriginEntry[] = [{ module: 'ctradius', auth: 'view', authId: 1, effectiveValue: true, originTypes: ['superAdmin'] }];
    it('needs super admin, view and create custom category', () => {
        expect(isOperator(perms({ 'create custom category': true }), sa)).toBe(true);
        expect(isOperator(perms(), sa)).toBe(false);
        expect(isOperator(perms({ 'create custom category': true }), 'forbidden')).toBe(false);
        expect(isOperator(perms({ 'create custom category': true }), [{ ...sa[0]!, originTypes: ['person'] }])).toBe(false);
    });
});
