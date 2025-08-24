/*
 * Tower Defense Game
 *
 * This file implements a simple tower defense game in plain JavaScript
 * using the HTML5 Canvas API. It uses the rules and numbers from
 * the specification provided by the user. Five levels are included,
 * each with increasing difficulty and different wave compositions.
 *
 * The game persists towers and coins between levels. Towers are
 * repositioned to special carryover slots on each new level. The
 * player can place towers on buildable pads, upgrade them, and must
 * survive all waves to progress. Failing a level allows a retry
 * retaining the starting towers and coins for that level.
 */

(() => {
  const canvas = document.getElementById('gameCanvas');
  const ctx = canvas.getContext('2d');
  const statsDiv = document.getElementById('stats');
  const towerButtonsDiv = document.getElementById('tower-buttons');

  // Tile size used to convert game units to pixels. Each "tile" is 40px.
  const TILE_SIZE = 40;

  // Tower definitions based on the user specification. Damage values are per
  // shot; fireRate values are seconds per shot. Ranges are in tiles and
  // converted to pixels during usage. Upgrade costs correspond to moving
  // from level 0→1, 1→2, etc.
  const TOWER_TYPES = {
    arrow: {
      name: 'Arrow',
      cost: 60,
      upgradeCosts: [80, 120, 180],
      damage: [18, 28, 44, 70],
      fireRate: [0.9, 0.85, 0.8, 0.75],
      range: [4, 4.5, 5, 5.5],
      traits: { vsRunner: 0.15 },
    },
    cannon: {
      name: 'Cannon',
      cost: 110,
      upgradeCosts: [150, 220, 320],
      damage: [65, 95, 140, 210],
      fireRate: [1.6, 1.5, 1.5, 1.4],
      range: [3.8, 4.2, 4.6, 5],
      splashRadius: [1.2, 1.4, 1.6, 1.8],
      traits: { vsSwarm: 0.20, vsShielded: -0.20 },
    },
    frost: {
      name: 'Frost',
      cost: 90,
      upgradeCosts: [120, 160, 220],
      damage: [8, 10, 14, 18],
      fireRate: [1.0, 1.0, 1.0, 1.0],
      range: [3.5, 3.8, 4.2, 4.6],
      slow: [0.25, 0.3, 0.35, 0.4],
      traits: {},
    },
    tesla: {
      name: 'Tesla',
      cost: 140,
      upgradeCosts: [200, 260, 360],
      damage: [40, 60, 85, 120],
      fireRate: [1.0, 0.95, 0.9, 0.85],
      range: [4, 4.5, 5, 5.5],
      chains: [3, 4, 5, 6],
      traits: { ignoreShield: true, vsTank: -0.25 },
    },
    bombard: {
      name: 'Bombard',
      cost: 200,
      upgradeCosts: [260, 340, 440],
      damage: [150, 210, 290, 380],
      fireRate: [2.6, 2.4, 2.2, 2.0],
      range: [6, 6.5, 7, 7.5],
      minRange: 2,
      traits: { vsBoss: 0.25 },
    },
  };

  // Base enemy definitions. HP and other properties will be scaled by
  // level multipliers later. Coin rewards are per enemy killed. Some
  // enemies have additional behaviours like armor or shields.
  const ENEMY_TYPES = {
    crawler: { hp: 100, speed: 1.0, coin: 5 },
    runner: { hp: 70, speed: 1.7, coin: 6 },
    tank: { hp: 380, speed: 0.7, armor: [6, 8, 10], coin: 12 },
    shielded: { hp: 160, shield: 80, speed: 1.0, coin: 12 },
    regenerator: { hp: 220, speed: 1.1, regen: 0.04, coin: 10 },
    swarm: { hp: 45, speed: 1.3, pack: 6, coin: 2 },
  };

  // Level and boss multipliers. Enemies' HP (and shields) scale by
  // levelMultiplier and bosses by bossMultiplier.
  const LEVEL_MULTIPLIERS = [1.0, 1.35, 1.8, 2.4, 3.2];
  const BOSS_MULTIPLIERS = [45, 60, 80, 110, 160];

  // Helper functions for vectors.
  function distance(a, b) {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function lerpPoint(p1, p2, t) {
    return { x: lerp(p1.x, p2.x, t), y: lerp(p1.y, p2.y, t) };
  }

  /**
   * Path class stores waypoints and precomputes segment lengths so that
   * positions along the path can be queried easily given a distance.
   */
  class Path {
    constructor(points) {
      this.points = points;
      this.segments = [];
      this.totalLength = 0;
      this.cumulative = [];
      for (let i = 0; i < points.length - 1; i++) {
        const start = points[i];
        const end = points[i + 1];
        const len = distance(start, end);
        this.segments.push({ start, end, length: len });
        this.totalLength += len;
        this.cumulative.push(this.totalLength);
      }
    }

    /**
     * Returns the point on the path at a given distance from the start.
     * If distance exceeds path length, returns the final point.
     */
    getPointAt(dist) {
      if (dist <= 0) return this.points[0];
      if (dist >= this.totalLength) return this.points[this.points.length - 1];
      // find segment index
      let i = 0;
      let prevCum = 0;
      while (i < this.segments.length && this.cumulative[i] < dist) {
        i++;
      }
      const seg = this.segments[i];
      const segStartDist = this.cumulative[i] - seg.length;
      const t = (dist - segStartDist) / seg.length;
      return lerpPoint(seg.start, seg.end, t);
    }
  }

  /**
   * Enemy class representing a single enemy moving along a path. Handles
   * movement, taking damage, slowing, regen, and shield interactions.
   */
  class Enemy {
    constructor(type, levelMultiplier, armorLevel = 0) {
      this.type = type;
      const base = ENEMY_TYPES[type];
      // Apply level multiplier to base HP and shield if present.
      this.maxHp = base.hp * levelMultiplier;
      this.hp = this.maxHp;
      if (base.shield) {
        this.shieldMax = base.shield * levelMultiplier;
        this.shield = this.shieldMax;
      }
      this.baseSpeed = base.speed;
      this.speed = this.baseSpeed;
      this.coin = base.coin;
      // Tanks get armor scaling by level index; armorLevel will be 0,1,2 for levels (1,3,5)
      if (base.armor) {
        // armor array length 3; choose appropriate index; clamp
        const idx = Math.min(armorLevel, base.armor.length - 1);
        this.armor = base.armor[idx];
      } else {
        this.armor = 0;
      }
      this.regenRate = base.regen || 0;
      this.pack = base.pack || 1;
      // Movement along path
      this.distanceTravelled = 0;
      this.slowFactor = 0; // current slow percentage (0-1)
      this.slowUntil = 0;
      this.alive = true;
    }
    /**
     * Updates the enemy's position and status. dt is seconds since last update.
     * path is the Path instance to follow.
     */
    update(dt, path, currentTime) {
      if (!this.alive) return;
      // Apply regen if out of damage for >2 seconds.
      // We'll track lastDamageTime to implement regen.
      if (this.regenRate && currentTime - this.lastDamageTime > 2) {
        // regen at regenRate * maxHp per second.
        this.hp = Math.min(this.maxHp, this.hp + this.regenRate * this.maxHp * dt);
      }
      // Update slow effect; if expired, reset speed.
      if (currentTime > this.slowUntil) {
        this.slowFactor = 0;
      }
      const effectiveSpeed = this.baseSpeed * (1 - this.slowFactor);
      this.distanceTravelled += effectiveSpeed * TILE_SIZE * dt;
      // get new position
      this.position = path.getPointAt(this.distanceTravelled);
    }
    /**
     * Apply damage to the enemy. Handles shields, armor and death. tower is
     * passed to allow trait-based modifiers.
     */
    applyDamage(amount, tower, isSplash = false) {
      if (!this.alive) return 0;
      let dmg = amount;
      // Tower type traits modifications:
      if (tower && tower.type && tower.level !== undefined) {
        const tdef = TOWER_TYPES[tower.type];
        if (this.type === 'runner' && tdef.traits.vsRunner) {
          dmg *= 1 + tdef.traits.vsRunner;
        }
        if (this.type === 'swarm' && tdef.traits.vsSwarm) {
          dmg *= 1 + tdef.traits.vsSwarm;
        }
        if (this.type === 'tank' && tdef.traits.vsTank) {
          dmg *= 1 + tdef.traits.vsTank;
        }
        if (this.type === 'shielded' && tdef.traits.vsShielded) {
          dmg *= 1 + tdef.traits.vsShielded;
        }
        if (this.type === 'boss' && tdef.traits.vsBoss) {
          dmg *= 1 + tdef.traits.vsBoss;
        }
      }
      // If shielded and shield present and tower doesn't ignore shield
      if (this.shield && this.shield > 0) {
        if (!(tower && TOWER_TYPES[tower.type] && TOWER_TYPES[tower.type].traits.ignoreShield)) {
          // Damage goes to shield
          const shieldDamage = Math.min(this.shield, dmg);
          this.shield -= shieldDamage;
          dmg -= shieldDamage;
          if (dmg <= 0) {
            this.lastDamageTime = performance.now() / 1000;
            return 0;
          }
        }
      }
      // Apply armor mitigation per hit
      if (this.armor) {
        dmg = Math.max(0, dmg - this.armor);
      }
      this.hp -= dmg;
      this.lastDamageTime = performance.now() / 1000;
      if (this.hp <= 0) {
        this.alive = false;
      }
      return dmg;
    }
    /**
     * Apply a slow effect of `factor` until `currentTime + duration`. Higher
     * slow factors override lower ones.
     */
    applySlow(factor, duration, currentTime) {
      if (factor > this.slowFactor) {
        this.slowFactor = factor;
        this.slowUntil = currentTime + duration;
      }
    }
  }

  /**
   * Tower class representing a placed tower. Towers shoot at enemies
   * automatically based on their fire rate and range. Each tower has
   * upgrade levels from 0 to 3.
   */
  class Tower {
    constructor(type, x, y) {
      this.type = type;
      this.x = x;
      this.y = y;
      this.level = 0;
      this.cooldown = 0; // time until next shot
    }
    /**
     * Returns the pixel range of this tower based on its level.
     */
    getRangePx() {
      const rng = TOWER_TYPES[this.type].range[this.level] * TILE_SIZE;
      return rng;
    }
    /**
     * Returns the splash radius (if any) in pixels. For towers without splash,
     * returns 0.
     */
    getSplashPx() {
      const def = TOWER_TYPES[this.type];
      if (def.splashRadius) {
        return def.splashRadius[this.level] * TILE_SIZE;
      }
      return 0;
    }
    /**
     * Update tower cooldown and fire at enemies if possible. Enemies array
     * includes all current enemies. Coins is passed by reference to add
     * reward on kills.
     */
    update(dt, enemies, coins, currentTime) {
      this.cooldown -= dt;
      if (this.cooldown > 0) return;
      const def = TOWER_TYPES[this.type];
      const range = this.getRangePx();
      // Acquire targets depending on tower type
      // Arrow/Frost/Tesla/Bombard: pick first enemy within range by distance to base (farthest along path)
      // Cannon: similar but apply splash
      let targets = [];
      for (const enemy of enemies) {
        if (!enemy.alive) continue;
        const d = distance({ x: this.x, y: this.y }, enemy.position);
        // For Bombard, enforce min range
        if (this.type === 'bombard') {
          const minRange = TOWER_TYPES[this.type].minRange * TILE_SIZE;
          if (d < minRange) continue;
        }
        if (d <= range) {
          targets.push({ enemy, distance: d });
        }
      }
      if (targets.length === 0) return;
      // Sort by distance travelled (descending) so we hit the one closest to base first.
      targets.sort((a, b) => b.enemy.distanceTravelled - a.enemy.distanceTravelled);
      // Attack logic depending on tower
      const dmg = def.damage[this.level];
      const fireRate = def.fireRate[this.level];
      if (this.type === 'cannon') {
        // Hit primary target and splash around
        const primary = targets[0].enemy;
        const splash = this.getSplashPx();
        // Determine damage modifiers for shielded vs swarm inside applyDamage
        primary.applyDamage(dmg, this);
        if (!primary.alive) {
          coins.value += primary.coin;
        }
        if (splash > 0) {
          for (let i = 1; i < targets.length; i++) {
            const t = targets[i];
            if (distance({ x: primary.position.x, y: primary.position.y }, t.enemy.position) <= splash) {
              t.enemy.applyDamage(dmg * 0.75, this, true);
              if (!t.enemy.alive) {
                coins.value += t.enemy.coin;
              }
            }
          }
        }
      } else if (this.type === 'tesla') {
        // Chain damage across multiple targets
        const chainCount = def.chains[this.level];
        let currentDmg = dmg;
        let count = 0;
        for (const t of targets) {
          t.enemy.applyDamage(currentDmg, this);
          if (!t.enemy.alive) {
            coins.value += t.enemy.coin;
          }
          count++;
          if (count >= chainCount) break;
          currentDmg *= 0.8; // reduce by 20% per hop
        }
      } else if (this.type === 'frost') {
        // Slow plus small damage single target (no splash)
        const target = targets[0].enemy;
        target.applyDamage(dmg, this);
        target.applySlow(def.slow[this.level], 1.5, currentTime);
        if (!target.alive) {
          coins.value += target.coin;
        }
      } else {
        // Arrow and Bombard: single target
        const target = targets[0].enemy;
        target.applyDamage(dmg, this);
        if (!target.alive) {
          coins.value += target.coin;
        }
      }
      this.cooldown = fireRate;
    }
    /**
     * Upgrade the tower if possible and if player has enough coins. Returns
     * true if upgrade happened, false otherwise.
     */
    upgrade(coins) {
      const def = TOWER_TYPES[this.type];
      if (this.level >= def.upgradeCosts.length) return false;
      const cost = def.upgradeCosts[this.level];
      if (coins.value < cost) return false;
      coins.value -= cost;
      this.level++;
      return true;
    }
  }

  /**
   * Level class holds the configuration for a level: path, buildable
   * positions, carryover slots, wave definitions, and generates actual
   * enemies per wave.
   */
  class Level {
    constructor(config, levelIndex) {
      this.index = levelIndex;
      this.path = new Path(config.pathPoints);
      this.buildPositions = config.buildPositions;
      this.carryoverSlots = config.carryoverSlots;
      this.waves = config.waves;
      this.startingCoins = config.startingCoins;
      this.perWaveBonus = config.perWaveBonus;
      this.baseLives = config.baseLives;
    }
    /**
     * Prepare enemies for a given wave. HP multipliers and armor scaling
     * depend on the level. For Tanks, the armor array uses index based
     * on level index (0-4) mapping to armor levels 0-2.
     */
    createWaveEnemies(waveIndex) {
      const waveDef = this.waves[waveIndex];
      const enemies = [];
      const levelMult = LEVEL_MULTIPLIERS[this.index];
      // Determine armor scaling for tanks: level indices 0-4 → armor level 0,0,1,1,2 for L1..L5
      const armorLevel = this.index < 2 ? 0 : this.index < 4 ? 1 : 2;
      for (const group of waveDef) {
        const type = group.type;
        const count = group.count;
        if (type === 'swarm') {
          // Each swarm group spawns count packs of swarm (pack size defined in ENEMY_TYPES)
          for (let i = 0; i < count; i++) {
            // push pack; each swarm enemy is a separate Enemy instance
            for (let j = 0; j < ENEMY_TYPES.swarm.pack; j++) {
              enemies.push(new Enemy('swarm', levelMult, armorLevel));
            }
          }
        } else if (type === 'boss') {
          // Special handling for bosses: store multiplier
          const bossHP = ENEMY_TYPES.crawler.hp * levelMult * BOSS_MULTIPLIERS[this.index];
          const boss = new Enemy('boss', levelMult, armorLevel);
          boss.maxHp = bossHP;
          boss.hp = bossHP;
          boss.speed = 0.8; // bosses move slower than average
          boss.coin = 50 + this.index * 20;
          // Additional boss traits per level
          boss.traits = group.traits || {};
          enemies.push(boss);
        } else {
          for (let i = 0; i < count; i++) {
            enemies.push(new Enemy(type, levelMult, armorLevel));
          }
        }
      }
      return enemies;
    }
  }

  /**
   * Game class orchestrates the entire game: switching levels, spawning
   * enemies, updating towers and enemies, handling user input, and
   * rendering. It also tracks coins, lives, and wave progression.
   */
  class Game {
    constructor(levelConfigs) {
      this.levelConfigs = levelConfigs;
      this.levelIndex = 0;
      this.towers = [];
      this.savedTowers = [];
      this.coins = { value: 0 };
      this.baseLives = 20;
      this.currentLevel = null;
      this.waveIndex = 0;
      this.enemies = [];
      this.spawnTimer = 0;
      this.spawnIndex = 0;
      this.currentWaveEnemies = [];
      this.state = 'init'; // init, build, running, victory, defeat
      this.selectedTowerType = 'arrow';
      // Bind event handlers
      this.handleCanvasClick = this.handleCanvasClick.bind(this);
      canvas.addEventListener('click', this.handleCanvasClick);
      // UI buttons
      this.createTowerButtons();
      // Start first level
      this.loadLevel(this.levelIndex);
      this.lastUpdateTime = performance.now() / 1000;
      requestAnimationFrame(this.loop.bind(this));
    }
    /**
     * Set up the UI buttons for tower selection.
     */
    createTowerButtons() {
      for (const key of Object.keys(TOWER_TYPES)) {
        const def = TOWER_TYPES[key];
        const btn = document.createElement('div');
        btn.className = 'tower-button';
        btn.innerText = `${def.name} ($${def.cost})`;
        btn.addEventListener('click', () => {
          this.selectedTowerType = key;
          // update selected class
          Array.from(towerButtonsDiv.children).forEach((child) => child.classList.remove('selected'));
          btn.classList.add('selected');
        });
        towerButtonsDiv.appendChild(btn);
      }
      // Initially select the first tower
      if (towerButtonsDiv.children.length > 0) {
        towerButtonsDiv.children[0].classList.add('selected');
      }
    }
    /**
     * Load a level by index, reposition carryover towers, reset wave and enemies.
     */
    loadLevel(index) {
      this.levelIndex = index;
      const config = this.levelConfigs[index];
      this.currentLevel = new Level(config, index);
      // Set coins: starting coins plus leftover from previous level
      this.coins.value = (index === 0 ? 0 : this.coins.value) + this.currentLevel.startingCoins;
      this.baseLives = this.currentLevel.baseLives;
      this.waveIndex = 0;
      this.state = 'build';
      // Position saved towers into carryover slots
      const newTowerPositions = [];
      if (this.towers.length > 0) {
        // Determine carryover positions, limited by carryoverSlots
        const slots = this.currentLevel.carryoverSlots;
        for (let i = 0; i < this.towers.length; i++) {
          const posIndex = i < slots && i < this.currentLevel.buildPositions.length ? i : i % this.currentLevel.buildPositions.length;
          const pos = this.currentLevel.buildPositions[posIndex];
          const tower = this.towers[i];
          tower.x = pos.x;
          tower.y = pos.y;
          newTowerPositions.push(tower);
          // mark build position as occupied
          pos.occupied = true;
        }
      }
      this.towers = newTowerPositions;
      this.enemies = [];
      this.currentWaveEnemies = [];
      this.spawnIndex = 0;
      this.spawnTimer = 0;
      // Clear build positions occupation for empty positions
      for (const pos of this.currentLevel.buildPositions) {
        if (!pos.occupied) pos.occupied = false;
      }
    }
    /**
     * Handles canvas clicks for placing and upgrading towers. If click is on
     * build position and empty, place tower. If click is on existing tower,
     * attempt upgrade.
     */
    handleCanvasClick(evt) {
      const rect = canvas.getBoundingClientRect();
      const x = evt.clientX - rect.left;
      const y = evt.clientY - rect.top;
      if (this.state !== 'build' && this.state !== 'running') return;
      // Check if click on tower: allow upgrade
      for (const tower of this.towers) {
        const d = distance({ x, y }, tower);
        if (d < 20) {
          const upgraded = tower.upgrade(this.coins);
          if (upgraded) {
            // nothing else
          }
          return;
        }
      }
      // Check buildable positions
      for (const pos of this.currentLevel.buildPositions) {
        if (!pos.occupied) {
          const d = distance({ x, y }, pos);
          if (d < 20) {
            // place tower if enough coins
            const def = TOWER_TYPES[this.selectedTowerType];
            if (this.coins.value >= def.cost) {
              this.coins.value -= def.cost;
              const tower = new Tower(this.selectedTowerType, pos.x, pos.y);
              this.towers.push(tower);
              pos.occupied = true;
            }
            return;
          }
        }
      }
    }
    /**
     * Initiates the next wave if available. After all waves, marks victory.
     */
    startNextWave() {
      if (this.waveIndex >= this.currentLevel.waves.length) {
        // All waves completed: victory
        this.state = 'victory';
        return;
      }
      // Grant per-wave bonus before new wave
      this.coins.value += this.currentLevel.perWaveBonus;
      // Generate enemies for this wave
      this.currentWaveEnemies = this.currentLevel.createWaveEnemies(this.waveIndex);
      this.enemies.push(...this.currentWaveEnemies);
      this.waveIndex++;
      this.spawnIndex = 0;
      this.spawnTimer = 0;
      this.state = 'running';
    }
    /**
     * Update game state, spawn enemies gradually, update towers and enemies.
     */
    update(dt) {
      const now = performance.now() / 1000;
      if (this.state === 'running') {
        // Spawn enemies every 0.5 seconds
        this.spawnTimer += dt;
        while (this.spawnTimer > 0.5 && this.spawnIndex < this.currentWaveEnemies.length) {
          this.spawnTimer -= 0.5;
          const enemy = this.currentWaveEnemies[this.spawnIndex++];
          // Spawn at start of path; assign unique start positions for multi-lane
          enemy.distanceTravelled = 0;
          enemy.position = this.currentLevel.path.getPointAt(0);
        }
        // Update enemies
        for (const enemy of this.enemies) {
          if (!enemy.alive) continue;
          enemy.update(dt, this.currentLevel.path, now);
          // Check if reached end of path (passed last point)
          if (enemy.distanceTravelled >= this.currentLevel.path.totalLength) {
            enemy.alive = false;
            this.baseLives -= 1;
            if (enemy.type === 'boss') {
              this.baseLives -= 4; // boss counts as 5 lives total
            }
            if (this.baseLives <= 0) {
              this.state = 'defeat';
            }
          }
        }
        // Remove dead enemies and grant coins (handled in towers)
        this.enemies = this.enemies.filter((e) => e.alive);
        // If wave completed and no more enemies to spawn
        if (this.spawnIndex >= this.currentWaveEnemies.length && this.enemies.length === 0) {
          // Next wave or victory
          this.state = 'build';
        }
      }
      // Update towers always in build/running state
      if (this.state === 'running' || this.state === 'build') {
        for (const tower of this.towers) {
          tower.update(dt, this.enemies, this.coins, now);
        }
      }
    }
    /**
     * Draw the game: path, build positions, towers, enemies, UI.
     */
    draw() {
      // Clear
      ctx.fillStyle = '#222';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      // Draw path
      ctx.strokeStyle = '#555';
      ctx.lineWidth = TILE_SIZE; // draw path as thick band
      ctx.lineCap = 'round';
      ctx.beginPath();
      const pts = this.currentLevel.path.points;
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.stroke();
      // Draw build pads
      for (const pos of this.currentLevel.buildPositions) {
        ctx.fillStyle = pos.occupied ? '#777' : '#444';
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, 12, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#999';
        ctx.stroke();
      }
      // Draw towers
      for (const tower of this.towers) {
        ctx.fillStyle = {
          arrow: '#6ab04c',
          cannon: '#f0932b',
          frost: '#74b9ff',
          tesla: '#8e44ad',
          bombard: '#d35400',
        }[tower.type];
        ctx.beginPath();
        ctx.arc(tower.x, tower.y, 15, 0, Math.PI * 2);
        ctx.fill();
        // draw level indicator
        ctx.fillStyle = '#fff';
        ctx.font = '10px Arial';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${tower.level + 1}`, tower.x, tower.y);
      }
      // Draw enemies
      for (const enemy of this.enemies) {
        ctx.fillStyle = {
          crawler: '#e84118',
          runner: '#c23616',
          tank: '#2f3640',
          shielded: '#00a8ff',
          regenerator: '#0097e6',
          swarm: '#fbc531',
          boss: '#e84118',
        }[enemy.type] || '#ffffff';
        const r = enemy.type === 'swarm' ? 5 : enemy.type === 'tank' ? 14 : 10;
        ctx.beginPath();
        ctx.arc(enemy.position.x, enemy.position.y, r, 0, Math.PI * 2);
        ctx.fill();
        // draw HP bar
        const barWidth = 20;
        const barHeight = 3;
        const hpPct = enemy.hp / enemy.maxHp;
        ctx.fillStyle = '#444';
        ctx.fillRect(enemy.position.x - barWidth / 2, enemy.position.y - r - 8, barWidth, barHeight);
        ctx.fillStyle = '#27ae60';
        ctx.fillRect(enemy.position.x - barWidth / 2, enemy.position.y - r - 8, barWidth * hpPct, barHeight);
        // Shield bar
        if (enemy.shield && enemy.shield > 0) {
          const shieldPct = enemy.shield / enemy.shieldMax;
          ctx.fillStyle = '#2980b9';
          ctx.fillRect(enemy.position.x - barWidth / 2, enemy.position.y - r - 12, barWidth * shieldPct, barHeight);
        }
      }
      // Draw UI text
      statsDiv.innerHTML = `Level ${this.levelIndex + 1}/5 &nbsp; Wave ${Math.min(this.waveIndex + (this.state === 'running' ? 1 : 0), this.currentLevel.waves.length)}/${this.currentLevel.waves.length} &nbsp; Coins: ${Math.floor(this.coins.value)} &nbsp; Lives: ${this.baseLives}`;
      // If victory or defeat, overlay message
      if (this.state === 'victory' || this.state === 'defeat') {
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#fff';
        ctx.font = '40px Arial';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (this.state === 'victory') {
          ctx.fillText('Level Complete!', canvas.width / 2, canvas.height / 2 - 20);
          ctx.font = '20px Arial';
          ctx.fillText('Click to continue', canvas.width / 2, canvas.height / 2 + 20);
        } else {
          ctx.fillText('Game Over', canvas.width / 2, canvas.height / 2 - 20);
          ctx.font = '20px Arial';
          ctx.fillText('Click to retry', canvas.width / 2, canvas.height / 2 + 20);
        }
      }
    }
    /**
     * Main loop: update and draw continuously.
     */
    loop() {
      const now = performance.now() / 1000;
      const dt = now - this.lastUpdateTime;
      this.lastUpdateTime = now;
      this.update(dt);
      this.draw();
      requestAnimationFrame(this.loop.bind(this));
    }
  }

  // Level configuration definitions. Each level defines pathPoints (pixel
  // coordinates), buildPositions (pads where towers can be placed), number
  // of carryoverSlots to accept towers from previous level, wave
  // definitions, and starting coins/lives/bonus. Paths and positions are
  // designed to roughly match the shapes described in the specification.
  const LEVEL_CONFIGS = [
    {
      // Level 1: Straight Shot (S-curve)
      pathPoints: [
        { x: 0, y: 100 },
        { x: 200, y: 100 },
        { x: 200, y: 400 },
        { x: 600, y: 400 },
        { x: 600, y: 550 },
        { x: 960, y: 550 },
      ],
      buildPositions: [
        { x: 120, y: 200 },
        { x: 120, y: 300 },
        { x: 280, y: 200 },
        { x: 280, y: 300 },
        { x: 440, y: 250 },
        { x: 440, y: 350 },
        { x: 760, y: 300 },
        { x: 760, y: 450 },
        { x: 880, y: 450 },
        { x: 520, y: 500 },
      ],
      carryoverSlots: 5,
      startingCoins: 220,
      perWaveBonus: 20,
      baseLives: 20,
      waves: [
        [ { type: 'crawler', count: 12 } ],
        [ { type: 'crawler', count: 8 }, { type: 'runner', count: 6 } ],
        [ { type: 'crawler', count: 14 }, { type: 'tank', count: 1 } ],
        [ { type: 'runner', count: 10 }, { type: 'shielded', count: 1 } ],
        [ { type: 'tank', count: 2 }, { type: 'crawler', count: 8 } ],
        [ { type: 'shielded', count: 2 }, { type: 'crawler', count: 10 } ],
        [ { type: 'regenerator', count: 2 }, { type: 'runner', count: 8 } ],
        [ { type: 'tank', count: 3 }, { type: 'crawler', count: 8 } ],
        [ { type: 'shielded', count: 3 }, { type: 'runner', count: 8 } ],
        [ { type: 'crawler', count: 6 }, { type: 'boss', count: 1 } ],
      ],
    },
    {
      // Level 2: Forked River (two lanes merge)
      pathPoints: [
        { x: 0, y: 150 },
        { x: 300, y: 150 },
        { x: 300, y: 350 },
        { x: 960, y: 350 },
      ],
      buildPositions: [
        { x: 120, y: 80 },
        { x: 120, y: 220 },
        { x: 220, y: 220 },
        { x: 220, y: 80 },
        { x: 350, y: 250 },
        { x: 450, y: 250 },
        { x: 550, y: 250 },
        { x: 650, y: 250 },
        { x: 750, y: 250 },
        { x: 850, y: 250 },
        { x: 550, y: 150 },
        { x: 750, y: 400 },
      ],
      carryoverSlots: 6,
      startingCoins: 0,
      perWaveBonus: 40,
      baseLives: 20,
      waves: [
        [ { type: 'runner', count: 8 }, { type: 'crawler', count: 8 } ],
        [ { type: 'tank', count: 2 }, { type: 'crawler', count: 8 } ],
        [ { type: 'swarm', count: 12 } ],
        [ { type: 'shielded', count: 3 }, { type: 'runner', count: 6 } ],
        [ { type: 'regenerator', count: 2 }, { type: 'crawler', count: 10 } ],
        [ { type: 'tank', count: 4 } ],
        [ { type: 'shielded', count: 4 }, { type: 'swarm', count: 8 } ],
        [ { type: 'regenerator', count: 6 }, { type: 'runner', count: 6 } ],
        [ { type: 'tank', count: 6 }, { type: 'crawler', count: 8 } ],
        [ { type: 'boss', count: 1 } ],
      ],
    },
    {
      // Level 3: Switchbacks (zig-zag)
      pathPoints: [
        { x: 0, y: 200 },
        { x: 800, y: 200 },
        { x: 800, y: 300 },
        { x: 200, y: 300 },
        { x: 200, y: 400 },
        { x: 800, y: 400 },
        { x: 800, y: 500 },
        { x: 200, y: 500 },
        { x: 200, y: 600 },
        { x: 960, y: 600 },
      ],
      buildPositions: [
        { x: 150, y: 150 }, { x: 250, y: 250 }, { x: 350, y: 150 }, { x: 450, y: 250 },
        { x: 550, y: 150 }, { x: 650, y: 250 }, { x: 750, y: 150 }, { x: 150, y: 350 },
        { x: 250, y: 450 }, { x: 350, y: 350 }, { x: 450, y: 450 }, { x: 550, y: 350 },
        { x: 650, y: 450 }, { x: 750, y: 350 }, { x: 150, y: 550 }, { x: 250, y: 650 },
        { x: 350, y: 550 }, { x: 450, y: 650 }, { x: 550, y: 550 }, { x: 650, y: 650 },
        { x: 750, y: 550 },
      ],
      carryoverSlots: 7,
      startingCoins: 0,
      perWaveBonus: 60,
      baseLives: 20,
      waves: [
        [ { type: 'crawler', count: 20 } ],
        [ { type: 'runner', count: 12 }, { type: 'crawler', count: 8 } ],
        [ { type: 'tank', count: 4 }, { type: 'crawler', count: 8 } ],
        [ { type: 'shielded', count: 4 }, { type: 'runner', count: 8 } ],
        [ { type: 'swarm', count: 24 } ],
        [ { type: 'regenerator', count: 6 }, { type: 'crawler', count: 10 } ],
        [ { type: 'tank', count: 6 }, { type: 'shielded', count: 4 } ],
        [ { type: 'regenerator', count: 8 }, { type: 'runner', count: 12 } ],
        [ { type: 'tank', count: 8 }, { type: 'swarm', count: 12 } ],
        [ { type: 'boss', count: 1 } ],
      ],
    },
    {
      // Level 4: Islets of Fire (three lanes converge)
      pathPoints: [
        { x: 0, y: 150 },
        { x: 300, y: 150 },
        { x: 300, y: 350 },
        { x: 960, y: 350 },
      ],
      buildPositions: [
        { x: 150, y: 70 }, { x: 150, y: 230 }, { x: 150, y: 400 },
        { x: 350, y: 250 }, { x: 450, y: 250 }, { x: 550, y: 250 },
        { x: 650, y: 250 }, { x: 750, y: 250 }, { x: 850, y: 250 },
        { x: 650, y: 150 }, { x: 750, y: 400 }, { x: 550, y: 400 },
        { x: 650, y: 500 },
      ],
      carryoverSlots: 8,
      startingCoins: 0,
      perWaveBonus: 80,
      baseLives: 20,
      waves: [
        [ { type: 'runner', count: 18 } ],
        [ { type: 'regenerator', count: 6 }, { type: 'crawler', count: 6 } ],
        [ { type: 'tank', count: 6 } ],
        [ { type: 'shielded', count: 6 }, { type: 'swarm', count: 12 } ],
        [ { type: 'runner', count: 10 }, { type: 'crawler', count: 10 } ],
        [ { type: 'tank', count: 8 }, { type: 'shielded', count: 6 } ],
        [ { type: 'regenerator', count: 12 }, { type: 'swarm', count: 12 } ],
        [ { type: 'tank', count: 10 }, { type: 'runner', count: 10 } ],
        [ { type: 'shielded', count: 6 }, { type: 'regenerator', count: 6 }, { type: 'swarm', count: 12 } ],
        [ { type: 'boss', count: 1 } ],
      ],
    },
    {
      // Level 5: Gauntlet (long path)
      pathPoints: [
        { x: 0, y: 200 },
        { x: 400, y: 200 },
        { x: 400, y: 500 },
        { x: 800, y: 500 },
        { x: 800, y: 300 },
        { x: 960, y: 300 },
      ],
      buildPositions: [
        { x: 150, y: 100 }, { x: 250, y: 100 }, { x: 350, y: 100 },
        { x: 450, y: 300 }, { x: 550, y: 300 }, { x: 650, y: 300 },
        { x: 450, y: 600 }, { x: 550, y: 600 }, { x: 650, y: 600 },
        { x: 850, y: 400 }, { x: 850, y: 500 },
        { x: 850, y: 200 }, { x: 750, y: 100 }, { x: 650, y: 100 },
        { x: 550, y: 100 }, { x: 450, y: 100 }, { x: 350, y: 600 },
        { x: 250, y: 600 }, { x: 150, y: 600 },
      ],
      carryoverSlots: 10,
      startingCoins: 0,
      perWaveBonus: 100,
      baseLives: 20,
      waves: [
        [ { type: 'crawler', count: 24 } ],
        [ { type: 'runner', count: 16 } ],
        [ { type: 'tank', count: 8 }, { type: 'crawler', count: 12 } ],
        [ { type: 'shielded', count: 10 }, { type: 'swarm', count: 12 } ],
        [ { type: 'regenerator', count: 12 }, { type: 'runner', count: 12 } ],
        [ { type: 'tank', count: 10 }, { type: 'shielded', count: 10 } ],
        [ { type: 'swarm', count: 20 }, { type: 'regenerator', count: 8 } ],
        [ { type: 'tank', count: 12 }, { type: 'runner', count: 12 } ],
        [ { type: 'regenerator', count: 8 }, { type: 'shielded', count: 8 }, { type: 'swarm', count: 20 } ],
        [ { type: 'boss', count: 1 } ],
      ],
    },
  ];

  // Instantiate and run the game
  const game = new Game(LEVEL_CONFIGS);
  // Handle clicks during victory/defeat to advance or retry
  canvas.addEventListener('click', () => {
    if (game.state === 'victory') {
      if (game.levelIndex < LEVEL_CONFIGS.length - 1) {
        game.loadLevel(game.levelIndex + 1);
      } else {
        // All levels complete; restart from level 1
        game.loadLevel(0);
      }
    } else if (game.state === 'defeat') {
      // Retry current level: reload level and reset towers/coins to saved state
      game.loadLevel(game.levelIndex);
    }
  });
})();