/**
 * gandi guide game: from an empty editor to a finished, lit, scrolling game, as one path of files and commands.
 * Every snippet here is taken from a game that was built this way and checked (the 灯塔归航 demo); keep them runnable.
 */
export const gameGuide = `Build a whole game from nothing. The project is a folder of files you edit with your normal tools; three commands move it.

1. CONNECT AND GET THE FILES
  gandi up                 starts the CLI hub, waits for the editor, binds it. First time only, the HUMAN opens the editor
                           (https://gandi.kuke.ink/editor/, another trusted site or a local one), clicks "连接 CLI / Connect CLI" in Settings (gear, top right) > CLI
                           and approves. up says so and waits. Run it again any time; it is a no-op when connected.
  gandi settings --set stageWidth=640 stageHeight=360 framerate=60 maxClones=unlimited
  gandi install gandiPhysics; gandi install gandiLighting; gandi install gandiParticles; gandi install gandiTilemap
  gandi install GandiKamera  (camera for a world wider than the screen)
  gandi pull game          writes game/主场景/<sprite>/..., game/代码/... and game/.gandi/sync.json (leave that one alone)
  After installing extensions pull again: their rig files (装配/...) appear for every sprite.

2. WHAT THE FOLDER IS (create a file to create the thing; push sends it)
  game/主场景/stage/                 the stage: main.js (global variables, flow), 造型/ backdrops, 场景设置/ scene-wide settings
  game/主场景/Hero/sprite.json       {"name":"Hero","x":-200,"y":0,"rotationStyle":"left-right"}  a new folder + this file = a new sprite
  game/主场景/Hero/main.js           the sprite's blocks as DSL (gandi guide syntax). More pages: any other .js file
  game/主场景/Hero/造型/stand.pixels.txt   a costume as pixel art; also *.svg, *.png (造型/order.json lists them, read-only)
  game/主场景/Hero/声音/jump.wav      a sound: *.wav, *.mp3, or *.score.json (gandi guide score)
  game/主场景/Hero/装配/@角色/物理.json  physics of the sprite; 碰撞体.json collision boxes; 光源.json lights; 材质.json how it takes
                                      and casts light; 粒子.json emitters. Each file read back shows $fields: every key explained
  game/主场景/Map/瓦片地图.json       a tile map (gandi guide tilemap)
  game/代码/lava.glsl                 code files; .glsl ones feed the shader blocks
  Deleting: delete the local file AND push with --delete (gandi rm deletes in the editor only; the folder would bring it back).
  Group sprites with "group//name" in sprite.json (UI//Score); keep one job per sprite (gandi guide organization).

3. ART AS TEXT
  stand.pixels.txt:
    # 12×16 pixels; scale 2; rotation center 6,16
    palette:
      . = transparent
      K = #1d1428
      S = #f2c79a
    ---
    ....KKKK....
    ...KSSSSK...
    (one row per line, every row the same width; up to 60 colours; scale 2 = each pixel is 2 stage units;
     rotation center in pixels from the top-left: 6,16 is bottom middle, right for a character standing on the ground)
  A walk cycle is several costumes (run1, run2, run3); switch with looks.switchcostumeto("run" + n).
  Generate big art (tile sheets, backgrounds) with a small script that writes these files, instead of typing them.

4. TERRAIN: A TILE MAP
  Tile sheet = a costume of the map sprite (tiles.pixels.txt, tiles 16×16 at scale 2 = 32 units). 瓦片地图.json:
  {"tags":["ladder"],
   "tilesets":[{"name":"ground","costume":"tiles","tileWidth":32,"tileHeight":32,
     "tiles":{"1":{"collide":"solid"},"2":{"collide":"solid","shape":"slope-r"},"3":{"collide":"platform","shape":"half-t"},
              "4":{"tags":["ladder"],"cast":"none"}}}],
   "maps":[{"name":"level","cols":150,"rows":32,"tileWidth":32,"tileHeight":32,"origin":[0,1024],
     "layers":[{"name":"far","collide":false,"parallax":[0.45,0.8],"legend":{"F":5},"rows":["...."]},
               {"name":"ground","cast":true,"legend":{"#":1,"/":2,"=":3,"H":4},"rows":["......", "..==..", "######"]}]}]}
  Solid tiles are physics ground with no hull to draw; slopes work with character physics; platform tiles are one-way.
  With the map sprite at (0,0) and origin [0, rows*32], tile (col,row) has its centre at x = col*32+16, y = (rows-row)*32-16.

5. THE PLAYER: CHARACTER PHYSICS (not hand-written gravity)
  装配/@角色/物理.json  {"on":true,"type":"character","fixedRotation":true,"maxSpeed":190,"jumpHeight":125,"stepHeight":14,
     "acceleration":1800,"deceleration":2400,"maxSlope":55,"wallJumpX":220,"wallJumpY":430,"climbSpeed":140,"swimStroke":190}
  装配/@角色/碰撞体.json [{"name":"body","on":true,"source":"box","width":22,"height":44,"dy":-22}]
    dx/dy offset the box centre from the costume's rotation centre, y DOWN: with the rotation centre at the feet,
    dy = -height/2 puts the bottom of the box at the feet (check: standing on flat ground, y = ground surface).
  Stage 场景设置/物理世界.json {"gravityY":-1500}  and 场景设置/场景.json {"view":"side"} (or "topdown")
  main.js:
    const dir = sprite.variable("dir", 0);
    when.flagclicked(() => {
        motion.setrotationstyle("left-right");
        gandiPhysics.teleportTo(-200, 100);
        while (true) {
            dir = 0;
            if (sensing.keypressed("right arrow")) { dir = 1; }
            if (sensing.keypressed("left arrow")) { dir = -1; }
            gandiPhysics.platformer(dir, sensing.keypressed("space"));
            /** the engine never mirrors the costume: face the way physics says (plain // comments are dropped) */
            if (gandiPhysics.charValue("facing") < 0) { motion.pointindirection(-90); } else { motion.pointindirection(90); }
            if (!gandiPhysics.isOnGround()) { looks.switchcostumeto("jump"); }
            else if (dir == 0) { looks.switchcostumeto("stand"); } else { looks.switchcostumeto("run1"); }
        }
    });
  Ladders: if (gandiTilemap.isTagAt(motion.xposition(), motion.yposition(), "ladder")) { gandiPhysics.climb(updown); } and keep
  passing left/right to platformer while climbing. Enemies: type "character" too; crates: "dynamic" with massMode "density".
  Moving platforms: "kinematic"; conveyor: "static" with surfaceSpeed. Bounce: gandiPhysics.setVel(vx, 650).
  Swimming: in water, platformer's jump is a stroke upward; it never lifts the player far out of open water. To climb out,
  swim against the bank and press jump: touching the bank gives a full jump. Keep banks within one jump of the surface.
  Soft bodies (gandiPhysics.enableSoft) are not rigid bodies: isTouching("Jelly") and charValue("groundObject") do not see
  them. Detect standing on one by position (sensing.of("x position", "Jelly")) or make the jelly rigid and wobble its costume.

6. CAMERA AND HUD (GandiKamera)
  Follow by script every frame, smoothed (reliable in the editor and in gandi run):
    camX += (motion.xposition() - camX) * 0.1;  camY += (motion.yposition() + 20 - camY) * 0.12;
    GandiKamera.setBoth(camX, camY);
  Keep it inside the level: GandiKamera.setBoundaries(top, bottom, left, right) once at the green flag (check: gandi blocks setBoundaries).
  HUD, title, sky: GandiKamera.setFixedOneSprite("__myself__", "unfollow") so they stay on screen. The stage backdrop moves
  with the camera: a sky that must stay put is a sprite at the back with "unfollow". Messages for the player go in a fixed
  HUD sprite too: a speech bubble (looks.say) far from the camera is off screen and not in gandi view.
  The mouse is in screen coordinates; in the world it is GandiKamera.getMouseXInMap() / getMouseYInMap().

7. LIGHT
  Stage 场景设置/光照.json {"on":true,"ambientColor":"#5a6cae","ambientIntensity":55,"bloom":55,"vignette":22,
     "lights":[{"name":"lamp1","x":2400,"y":640,"type":"point","color":"#ffd9a0","intensity":170,"radius":300,"shadows":true}]}
  A sprite's own lights: 装配/@角色/光源.json [{"name":"lantern","on":true,"type":"point","color":"#ffc27a","intensity":80,
     "radius":130,"shadows":true,"flicker":"fire"}]; a spot light follows the sprite's direction (a torch: "type":"spot","angle":30).
  材质.json: {"cast":"none"} for things that must not throw shadows (the player, HUD); HUD and sky: {"receive":0,"emission":100}.
  Tile layers block light with "cast":true. In side view a casting layer takes lamp light only on a thin rim of its
  surface; for brightly lit ground use "cast":false on the visible layer and let a separate layer cast the shadows.
  Directions: scene lights use 0 = up, 90 = right; a sprite's spot light is relative to the sprite's direction.
  Toggle in scripts: gandiLighting.switchLight("lantern", "on").
  Put scene lights in open air: a light inside solid tiles is a glowing disc in the rock. Compare gandi view with the light
  on and off to see what it actually lights; gandi state --sprite Hero --engine lists the lights on a sprite with positions.

8. WATER, PARTICLES, SOUND
  Water: a sprite that runs gandiPhysics.makeWater("lake", 600, 160) at the green flag (its x,y is the centre, top edge the
  surface); characters swim, dynamic bodies and soft bodies float. Flowing water that fills pits: makeFlowWater + pourWater.
  Events: gandiPhysics.whenLiquid("enter", "lake", ...) fires every time the player breaks the surface again (each swim
  stroke): play the splash only if the player was out of the water for a while (count frames out of water).
  Particles: 粒子.json [{"name":"embers","on":true,"effect":"sparks","when":"always","amount":40}] or
  gandiParticles.playAt(x, y, "sparks") once.
  Sound effects should sound real: write 16-bit PCM WAV files from your own code (filtered noise for steps and splashes, a
  falling sine for a thump, short rising sines for bubbles), not instrument notes. Music: a .score.json (gandi guide score).
  Play a jump sound when a jump actually starts: on the ground last frame, in the air now, rising
  (wasGround == 1 && !gandiPhysics.isOnGround() && gandiPhysics.myValue("vy") > 300). isOnGround() read right after
  platformer() is still true on the frame the jump begins. Footsteps: every n frames while walking on the ground.
  You cannot hear them: gandi view /主场景/Hero/声音/jump.wav --output jump.png draws the waveform and gives its duration
  and peak; check length and loudness.

9. PUSH, RUN, LOOK
  gandi push game          checks every page first; problems name the local file and line. A push goes in batches (new sprites
                           first); if a later batch fails, what was written is recorded, fix the file and push again
  gandi run --frames 120   then gandi view --output shot.png and look at it (camera, layering, light are only visible there)
  Real input: gandi run --json '{"frames":90,"inputs":[{"frame":0,"key":"right arrow","down":true},{"frame":30,"key":"space"}]}'
    a key with "down":true is released when the run ends unless it has "hold":true; continue with "greenFlag":false.
  gandi state --sprite Hero --engine   position plus what physics sees (body type, velocity, grounded, inWater)
  run results carry extensionWarnings: a block that failed inside an extension, a hidden sprite that still collides.
  Test each part of the level by placing the player there: "setup":[{"frame":5,"sprites":{"Hero":{"x":2400,"y":300}}}].
    setup without a frame applies after the first frame; a green-flag script that moves the sprite later (after a wait)
    moves it back, so give setup a frame after your own start-up code.

10. FINISH
  gandi export --output game.sb3 --force, and say what you tested and what you did not.

TRAPS THAT COST HOURS
  - Clone templates: a hidden original with physics still collides (an invisible wall). Set whenHidden:"off" in its 物理.json.
  - A sprite whose 物理.json is on is a rigid body; "make me soft" turns that off for the run (soft bodies need it off).
  - gandiPhysics.setFacing("turn") turns around every time it runs: use "left"/"right", or read charValue("facing").
  - One-shot effects (sounds, particles) belong on an edge (key pressed now and not last frame, a jump that just started),
    not on "key is down", which is true for many frames.
  - Declare broadcasts on every page that uses them: const won = broadcast("won");
  - A tip or HUD text that covers the play area is worse than none: small, at the top, fading after a few seconds.
  - The editor tab may reload (the human pressed F5): the project comes back by itself and the next command rebinds.
    If it says the project lacks your last changes, gandi push game --force sends your folder again.`;
