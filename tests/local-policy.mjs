// Демо: Исходные правила тестов. Они задают тестовые ожидания, но не используются работающим агентом.
import { registerHooks } from 'node:module';

if (!process.execArgv.includes('--test')) throw Error('This policy is for the Node test runner only');
const policy = new URL('../policy.mjs', import.meta.url).href;
registerHooks({
  // Демо: На вход получает «specifier», «context», «nextResolve». Для работы обращается к «URL», «nextResolve». Ответ передаётся туда, откуда вызвали функцию.
  resolve(specifier, context, nextResolve) {
    if (specifier === './permissions.json' && context.parentURL === policy)
      return { url: new URL('./permissions.fixture.json', import.meta.url).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
