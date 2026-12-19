# Model viewer

Click a `.ydr`, `.ydd`, `.yft` or `.ybn` file in the Explorer or run **FiveM: Open Model Viewer**. Use **3D model** to examine the geometry and **Textures** to inspect images embedded in the selected drawable. The viewer runs locally, leaves the model unchanged and refreshes when the file changes on disk.

## Controls

| Input | Action |
| --- | --- |
| Drag | Orbit |
| Shift-drag or right-drag | Pan |
| Scroll, `+`, `-` | Zoom |
| Arrow keys | Orbit in steps |
| Camera menu | Choose Perspective, Front, Right, Back, Left or Top |
| `0` or **Reset view** | Frame the model again |
| **Details** | Show or hide the inspector beside the model or below it in a narrow editor |

Z is up. The green axis points north (+Y), the red axis east (+X). The axes start at the model's origin, which is the pivot scripts use when attaching or placing it. A collision file in world coordinates has no origin nearby, so its axes sit at the centre of its floor.

## Models

| Format | What is shown |
| --- | --- |
| `.ydr` | The drawable. |
| `.ydd` | Each drawable of the dictionary, chosen from a list. |
| `.yft` | The main drawable of the fragment. Damaged variants, glass, cloth and physics are not shown. |

The inspector lists the model size, bounding box, triangles and vertices of the selected detail level, distances of all detail levels, materials, skeleton and lights. **Copy size** and **Copy box** give the dimensions as `vec3` values. **Copy model** gives a Lua backtick hash or a numeric hash.

The shading menu switches between textured, solid, one colour per material, and normals. **Wireframe**, **Grid** and **Bounds** are overlays.

### Embedded textures

Select **Textures** to see every image in the drawable's texture dictionary, including images unused by the materials. You can also click an embedded texture name under **Materials** to open that image directly. A `.ydd` can have different sets of images for each drawable.

Search by name, dimensions, format or a known shader input such as `diffuse`, `normal` or `specular`. Choose an available mip level, inspect **RGBA**, **RGB** or **Alpha**, and switch between a checkerboard, light or dark background. **Fit** shows the entire image. **100%** and **200%** let you examine individual pixels. **Copy name** and **Copy hash** use the selected texture.

**Export as PNG** saves the full-size image with all channels, independent of the displayed mip, background or zoom. Export supports decodable 2D textures up to 4096 × 4096. Previews use up to one megapixel. If an image within the export limit lacks a small mip, the viewer makes a reduced preview in memory.

The texture view opens first when the drawable has embedded images and no geometry, when WebGL 2 is unavailable, or when the highest detail level of a `.yft` has at most two triangles. This makes the artwork in livery fragments easy to find even when the mesh is just a rectangle. You can switch back to **3D model** at any time.

### Texturing the 3D model

Each material's diffuse texture is looked up by name, in this order:

1. textures embedded in the model file,
2. the texture dictionary that an archetype file (`.ytyp`) in the resource names for this model,
3. a `.ytd` with the model's name,
4. other `.ytd` files of the resource, the model's own folder first.

The renderer searches up to 16 dictionaries per model and prefers mips with a longest side of 512 pixels or less. **Materials** lists external sources and missing diffuse textures. Base-game archives are outside the search. Cutout, decal, glass, fence, foliage and hair shaders discard transparent texels. The preview shows shape and base colour and omits other blending, normal mapping, specular effects and tinting.

## Collision

A `.ybn` is drawn as its collision surfaces, coloured by surface type, with flat shading. The detail panel counts bounds by kind and triangles by surface type. Composite children are placed with their stored transforms. Sphere, capsule and cylinder polygons are tessellated coarsely; top-level capsule, cylinder and disc bounds are shown as their bounding boxes. The extent is measured from the surfaces themselves, because exported files often carry a stale root box.

Surface types are shown by number. The game's material names are not bundled.

## Limits

- Files up to 64 MiB; RSC7 pages expanding to at most 128 MiB.
- Legacy and Gen9 (GTA V Enhanced) models: `.ydr`/`.ydd` resource versions 165 and 159, `.yft` versions 162 and 171. A note under the Materials list says when a file uses the Gen9 layout. Other resource versions are rejected with the version named.
- Gen9 geometry with indices wider than 16 bits is not shown, and a Gen9 normal stored in a packed 10-bit format is replaced by a normal computed from the triangles. Neither occurred in the files checked.
- A detail level of at most 4 million vertices; a collision file of at most 3 million triangles.
- Up to 4,096 drawables per dictionary and 1,024 materials per drawable. The 3D renderer loads up to 96 diffuse textures. The texture viewer lists up to 2,048 images per embedded dictionary.
- Only the 3D canvas requires WebGL 2. Model details and the embedded texture viewer work without it.

## Format sources

The readers are written for this extension. Layouts were checked against CodeWalker at commit `485d56bec00262ed7fa472261cce7bbc6202b96e` ([Drawable.cs](https://github.com/dexyfex/CodeWalker/blob/485d56bec00262ed7fa472261cce7bbc6202b96e/CodeWalker.Core/GameFiles/Resources/Drawable.cs), [VertexType.cs](https://github.com/dexyfex/CodeWalker/blob/485d56bec00262ed7fa472261cce7bbc6202b96e/CodeWalker.Core/GameFiles/Resources/VertexType.cs), [Bounds.cs](https://github.com/dexyfex/CodeWalker/blob/485d56bec00262ed7fa472261cce7bbc6202b96e/CodeWalker.Core/GameFiles/Resources/Bounds.cs)) and against openly published resources: 3,283 models decoded with every vertex inside its bounding box, and 23 collision files. Texture decoding uses the same pinned decoder as the asset browser.

The Gen9 reader was checked on those same 3,283 models after converting them to the Gen9 layout with CodeWalker's own converter at that commit, plus one drawable dictionary of eight of them written in both layouts. Every Gen9 file decoded with every vertex inside its bounding box, and its positions, normals, texture coordinates, colours and indices were byte-identical to the legacy original at every detail level. Shader names and diffuse texture names matched for all 6,207 materials, and the 1,329 embedded textures matched in name, size, format and the pixels of every mip level of 4×4 pixels or more. No Gen9 file built by the game's own tools was available, so the check shows agreement with CodeWalker's writer rather than with Rockstar's: the converted files use one vertex layout family (32-bit float positions, normals and texture coordinates, 8-bit colours), and the half-float formats are covered by the tests only.

Two things differ from the legacy layout and are visible in the panel: a Gen9 material lists its textures in the order of the Gen9 shader's parameter table, which puts a tint palette before the diffuse texture, and Gen9 parameter names differ (`DiffuseTex` instead of `DiffuseSampler`). The diffuse texture is chosen by name in both layouts.

Tests build their own legacy and Gen9 drawables and bounds; no game asset is distributed.
