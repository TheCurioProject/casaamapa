// The ones every attack tries first; also with numbers or signs at the end.
const COMMON = new Set(
  ("password contraseña contrasena qwerty qwertyui qwertyuiop asdfghjk asdfghjkl zxcvbnm abcdefgh abcd1234 1q2w3e4r 1qaz2wsx q1w2e3r4 " +
    "administrador admin welcome bienvenido bienvenida iloveyou teamo tequiero mexico hotel recepcion calapms cala holamundo " +
    "superman princesa princess sunshine football futbol baseball monkey dragon master letmein trustno guadalupe").split(" "),
);
const runs = "01234567890123456789 98765432109876543210 abcdefghijklmnopqrstuvwxyz qwertyuiopasdfghjklzxcvbnm";

/** Only what would be guessed in a few tries: length matters more than symbols. */
export function weakPassword(password: string, email = "") {
  const text = password.toLowerCase();
  const word = text.replace(/[^\p{L}]+$/u, "").replace(/^[^\p{L}]+/u, "");
  const local = email.split("@")[0].toLowerCase();
  return (
    new Set(text).size < 4 ||
    runs.includes(text) ||
    COMMON.has(text) ||
    COMMON.has(word) ||
    (local.length >= 4 && (text === local || word === local)) ||
    (email !== "" && text === email.toLowerCase())
  );
}
