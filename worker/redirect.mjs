// Демо: Проверяет адрес, на который браузер вернётся после авторизации. Сам переход выполняется в Worker.
// Для настольного клиента выделен один адрес возврата. Провайдер проверяет
// регистрацию клиента, а владелец подтверждает вход в обоих вариантах.
const callback = "http://127.0.0.1:48571/callback";
// Демо: Проверяет адрес возврата после входа и отдаёт ответ «да» или «нет». Переход выполняет Worker.
export async function allowedRedirect(request, hosts, oauth) {
  const url = new URL(request.redirectUri);
  if (url.protocol === "https:")
    return !url.username && !url.password && !url.hash && hosts.includes(url.hostname);
  if (request.redirectUri !== callback || request.responseType !== "code" ||
      !request.state || request.codeChallengeMethod !== "S256" ||
      !/^[A-Za-z0-9_-]{43}$/.test(request.codeChallenge ?? "")) return false;
  const client = await oauth.lookupClient(request.clientId);
  return client?.redirectUris?.includes(callback) === true;
}
