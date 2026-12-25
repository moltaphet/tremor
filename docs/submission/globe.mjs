// Draws globe.svg for the PDF cover: the real quakes of the last seven days and the first cover's circle.
// Usage: node docs/submission/globe.mjs  (needs app/node_modules)
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
const req = createRequire(new URL("../../app/package.json", import.meta.url));
const { geoOrthographic, geoPath, geoCircle, geoGraticule10, geoDistance } = await import(req.resolve("d3-geo"));
const { feature } = await import(req.resolve("topojson-client"));
const topo = req("world-atlas/land-110m.json");
const S = 1000, mid = [148, 24];
const proj = geoOrthographic().clipAngle(90).rotate([-mid[0], -mid[1]]).scale(S / 2 - 2).translate([S / 2, S / 2]).precision(0.3);
const path = geoPath(proj).digits(1);
const week = await fetch("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson").then((r) => r.json());
const quakes = week.features.map((f) => ({ c: f.geometry.coordinates.slice(0, 2), m: f.properties.mag })).filter((q) => geoDistance(q.c, mid) < Math.PI / 2 - 0.03);
const dots = quakes.map((q) => { const [x, y] = proj(q.c); return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(4 + (q.m - 4.5) * 7).toFixed(1)}"/>`; }).join("");
const zone = path(geoCircle().center([139.65, 35.68]).radius(300 / 111.195).precision(3)());
writeFileSync(new URL("globe.svg", import.meta.url), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}"><circle cx="500" cy="500" r="498" fill="#0f3532"/><path d="${path(geoGraticule10())}" fill="none" stroke="#c5dbd0" stroke-opacity=".14"/><path d="${path(feature(topo, topo.objects.land))}" fill="#8fbfa8"/><path d="${zone}" fill="#ffc93d" fill-opacity=".35" stroke="#ffc93d" stroke-width="5"/><g fill="#f0355f" fill-opacity=".85">${dots}</g></svg>`);
console.log(`${quakes.length} of ${week.features.length} quakes drawn, feed generated ${new Date(week.metadata.generated).toISOString()}`);
