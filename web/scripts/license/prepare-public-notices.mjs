import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";

const webRoot = process.cwd();
const repositoryRoot = path.resolve(webRoot, "..");
const source = path.join(repositoryRoot, "legal/third-party/fonts/OFL.txt");
const destination = path.join(webRoot, "public/fonts/OFL.txt");

await mkdir(path.dirname(destination), { recursive: true });
await copyFile(source, destination);
