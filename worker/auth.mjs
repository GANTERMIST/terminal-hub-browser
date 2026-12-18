// Демо: Отпечаток — короткая строка, которую считаем из ключа односторонним способом.
// Демо: Сервер может сравнить отпечатки, не сохраняя исходный ключ в этой настройке.
export async function hash(s) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))),
    (x) => x.toString(16).padStart(2, "0")
  ).join("");
}
// Демо: Проверяем формат ключа и сравниваем вычисленный отпечаток с сохранённым.
export async function valid(s, h) {
  if (typeof s !== "string" || !/^[a-f0-9]{64}$/.test(s) || typeof h !== "string" || !/^[a-f0-9]{64}$/.test(h)) return false;
  const x = await hash(s);
  let z = 0;
  for (let i = 0; i < 64; i++) z |= x.charCodeAt(i) ^ h.charCodeAt(i);
  return z === 0;
}
