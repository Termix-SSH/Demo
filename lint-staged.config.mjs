const quote = (files) => files.map((file) => JSON.stringify(file)).join(" ");

const run = (commands) => (files) =>
  files.length ? commands.map((cmd) => `${cmd} ${quote(files)}`) : [];

export default {
  "*.{ts,tsx}": run(["eslint --fix", "prettier --write"]),
  "*.{js,jsx,mjs,cjs,json,css,md}": run(["prettier --write"]),
};
