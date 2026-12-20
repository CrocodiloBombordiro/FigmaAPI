import { createProgram } from './create-program.js';

try {
  process.loadEnvFile();
} catch {
  console.warn(' Файл .env не найден. Используются системные переменные окружения.');
}
const program = createProgram();

if (process.argv.length === 2) {
  program.outputHelp();
} else {
  await program.parseAsync(process.argv);
}
