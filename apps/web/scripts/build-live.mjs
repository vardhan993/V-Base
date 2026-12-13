/**
 * Build the bundle that goes to the live site.
 *
 * `apps/web/.env.local` points at the dev Convex deployment, and Vite lets that
 * file win over `.env`, so a plain `npm run build` ships the dev URL. This
 * script sets the production values for the build process, then checks the
 * output: if the prod deployment URL is missing, or the dev deployment name
 * appears anywhere in `dist/`, the build fails instead of shipping.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const PROD_CONVEX_URL = process.env.VITE_CONVEX_URL_LIVE || "https://good-panda-959.convex.cloud";
const DEV_DEPLOYMENT = "dutiful-cardinal-502";
const DIST = path.resolve("dist");

const env = {
  ...process.env,
  VITE_CONVEX_URL: PROD_CONVEX_URL,
};

console.log(`Building with Convex ${PROD_CONVEX_URL}`);

// A shell string runs the same way on Windows, macOS and Linux.
const build = spawnSync("npm run build", { env, stdio: "inherit", shell: true });
if (build.status !== 0) {
  console.error(`\nBuild failed. Nothing was shipped.${build.error ? ` (${build.error.message})` : ""}`);
  process.exit(build.status ?? 1);
}

const assetsDir = path.join(DIST, "assets");
const files = readdirSync(assetsDir).filter((name) => name.endsWith(".js"));
const withProd = files.filter((name) =>
  readFileSync(path.join(assetsDir, name), "utf8").includes(PROD_CONVEX_URL.replace("https://", "")),
);
const withDev = files.filter((name) =>
  readFileSync(path.join(assetsDir, name), "utf8").includes(DEV_DEPLOYMENT),
);

if (withDev.length > 0) {
  console.error(`\nRefusing to ship: the dev deployment is in ${withDev.join(", ")}.`);
  process.exit(1);
}
if (withProd.length === 0) {
  console.error(`\nRefusing to ship: ${PROD_CONVEX_URL} is in no bundle file.`);
  process.exit(1);
}

const entry = /assets\/index-[^"]*\.js/.exec(readFileSync(path.join(DIST, "index.html"), "utf8"));
console.log(`\nLive bundle: ${entry ? entry[0] : "(entry not found)"}`);
console.log(`Convex URL found in: ${withProd.join(", ")}`);
