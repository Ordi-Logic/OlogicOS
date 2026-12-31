import { expect, test } from 'vitest';
import i18n from '../i18n';
import { describeEvent } from './eventText';

test('rapport d’erreur : nature, endroit et répétitions lisibles', () => {
  const t = i18n.getFixedT('fr');
  const event = { type: 'core.error.http', moduleId: null, instanceId: null, payload: { name: 'TypeError', code: null, where: 'GET /api/x/:id', stack: [], count: 3 } };
  const text = describeEvent(event as never, t);
  for (const part of ["Erreur interne de l'API", 'TypeError', 'GET /api/x/:id', '×3']) expect(text).toContain(part);
});
