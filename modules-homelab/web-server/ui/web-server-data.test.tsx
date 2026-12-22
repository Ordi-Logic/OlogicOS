import { describe, expect, it } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { buildWhere, attr } from './data-types';
import { TagGenerator } from './TagGenerator';

describe('web-server : générateur de balise', () => {
  it('construit le filtre avec littéraux échappés et paramètres', () => {
    expect(buildWhere([
      { col: 'status', op: '=', value: ':q.status' }, { col: 'name', op: 'LIKE', value: "o'brien%" }, { col: 'id', op: 'IN', value: '1, 2' }, { col: 'note', op: 'IS NULL', value: '' }, { col: 'x', op: '=', value: '' },
    ])).toBe("status = :q.status AND name LIKE 'o''brien%' AND id IN (1, 2) AND note IS NULL");
    expect(attr('a"<b&')).toBe('a&quot;&lt;b&amp;');
  });

  it('sans base attachée : message ; avec base : balise offset/limit à copier', () => {
    const { rerender } = render(<TagGenerator dbs={[]} />);
    expect(screen.getByTestId('ws-taggen-empty')).toBeTruthy();
    rerender(<TagGenerator dbs={[{ alias: 'main', dbInstanceId: 'x', maxRows: 100, timeoutMs: 3000, tables: [{ name: 'orders', columns: ['id', 'status'], key: 'id' }] }]} />);
    fireEvent.change(screen.getByTestId('ws-taggen-offset'), { target: { value: '100' } });
    fireEvent.change(screen.getByTestId('ws-taggen-limit'), { target: { value: '20' } });
    const out = (screen.getByTestId('ws-taggen-output') as HTMLTextAreaElement).value;
    expect(out).toBe('<ol-data table="orders" offset="100" limit="20" var="data" />');
  });
});
