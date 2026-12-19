import test from 'node:test';
import assert from 'node:assert/strict';
import { getOptionFormFields, isComplexForm } from '../src/bot/utils/formFields.js';

test('getOptionFormFields parses valid JSON formFields', () => {
  const option = {
    id: 'opt-1',
    formFields: JSON.stringify([
      { id: 'ign', label: 'Tên Ingame', type: 'text', required: true },
      { id: 'issue', label: 'Mô tả lỗi', type: 'textarea', required: true },
    ]),
  };
  const fields = getOptionFormFields(option, [option]);
  assert.equal(fields.length, 2);
  assert.equal(fields[0].id, 'ign');
});

test('getOptionFormFields resolves inherited formFields from parent option', () => {
  const parent = {
    id: 'parent-1',
    formFields: JSON.stringify([{ id: 'server', label: 'Server', type: 'text' }]),
  };
  const child = {
    id: 'child-1',
    inheritFormFromId: 'parent-1',
    formFields: '[]',
  };
  const fields = getOptionFormFields(child, [parent, child]);
  assert.equal(fields.length, 1);
  assert.equal(fields[0].id, 'server');
});

test('isComplexForm detects forms with > 5 fields or select/checkbox', () => {
  assert.equal(isComplexForm([{ type: 'text' }, { type: 'textarea' }]), false);
  assert.equal(isComplexForm([{ type: 'select' }]), true);
  assert.equal(isComplexForm([{ type: 'checkbox' }]), true);
  assert.equal(isComplexForm([
    { type: 'text' }, { type: 'text' }, { type: 'text' },
    { type: 'text' }, { type: 'text' }, { type: 'text' },
  ]), true);
});
