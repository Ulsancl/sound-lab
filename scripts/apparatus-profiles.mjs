import { GEOMETRY as dimensions, hollowTubeMesh } from '../src/geometry.js';
import { boredBlockGeometry, capGeometry, capSealGeometry, collarSaddleGeometry,
  probeBodyGeometry, sleeveGeometry, supportBodyGeometry } from '../src/geometry-meshes.js';

function buffers(mesh) {
  return {
    positions: Array.from(mesh.getAttribute('position').array),
    normals: Array.from(mesh.getAttribute('normal').array),
  };
}

function collar(cutaway) {
  const data = hollowTubeMesh(.3, cutaway, 72);
  const { tube, collar } = dimensions;
  for (let i = 0; i < data.positions.length; i += 3) {
    data.positions[i] *= collar.widthM / .3;
    const radius = Math.hypot(data.positions[i + 1], data.positions[i + 2]);
    const target = radius < (tube.innerRadiusM + tube.outerRadiusM) / 2 ? collar.innerRadiusM : collar.outerRadiusM;
    data.positions[i + 1] *= target / radius;
    data.positions[i + 2] *= target / radius;
  }
  return data;
}

const { rails, guide, support, bench } = dimensions;
const bracket = (y, radius) => buffers(boredBlockGeometry({
  length: guide.bracketWidthM, bottom: bench.topY, top: y + radius + .006,
  halfWidth: radius + .007, bores: [{ y, radius }],
}));
const meshes = {
  full: hollowTubeMesh(1), cut: hollowTubeMesh(1, true), collarFull: collar(false), collarCut: collar(true),
  cap: buffers(capGeometry()), seal: buffers(capSealGeometry()), saddle: buffers(collarSaddleGeometry()),
  support: buffers(supportBodyGeometry()), probe: buffers(probeBodyGeometry()),
  supportBush: buffers(sleeveGeometry(support.bushInnerRadiusM, support.bushOuterRadiusM, support.bushLengthM)),
  probeBush: buffers(sleeveGeometry(guide.bushInnerRadiusM, guide.bushOuterRadiusM, guide.bushLengthM)),
  railBracket: bracket(rails.centerY, rails.radiusM), guideBracket: bracket(guide.centerY, guide.radiusM),
};
process.stdout.write(JSON.stringify({ dimensions, meshes }));
