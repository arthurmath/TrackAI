# Architecture

Jeu de course automobile 3D construit pour le web. 

## Start project
```bash
cd ai && uv sync  
cd ../game && npm install  
npm run dev
```

### Manually start python server
```bash
cd ai  
uv run main.py
```

### Tests

```bash
cd game
npm test            # unitaires et intégration (Node 22.18 minimum, vérifié avec Node 26)
npm run test:e2e    # parcours complet dans Chromium
npm run typecheck   # jeu et tests
```

Avant le premier test de bout en bout : `npx playwright install chromium`. Il lance son propre serveur, qui peut cohabiter avec `npm run dev`.


## Boucle principale

Le point d'entrée `main.ts` orchestre les systèmes persistants ; chaque course est encapsulée dans une `RaceSession` jettable. `App.start()` initialise le menu puis démarre la boucle avec `this.loop.start()`. La boucle est implémentée dans GameLoop.ts:23 : start() demande une première image au navigateur avec requestAnimationFrame(this.tick). À chaque image, tick() se redemande via requestAnimationFrame, avance la physique à pas fixe avec fixedUpdate, puis appelle render pour dessiner la scène.

La boucle `GameLoop` gère les images de toute l’application, des menus au jeu principal.

La course n’a pas sa propre boucle. `RaceSession` est créée quand l’application démarre une course, dans main.ts:203. Ensuite, `App.fixedUpdate()` vérifie qu’une session existe et lui transmet chaque pas physique avec `this.session.fixedUpdate(dt, racing)` (main.ts:274). C’est là que la session fait avancer la course.

Donc le chemin est : `GameLoop.tick()` → `App.fixedUpdate()` → `RaceSession.fixedUpdate()`. Dans les menus, il n’y a pas de `RaceSession` active, donc la course n’avance pas.


## Stack

| Couche      | Technologie                        |
| ----------- | ---------------------------------- |
| Build       | Vite + TypeScript                  |
| Rendu       | Three.js (WebGL)                   |
| Physique    | Rapier.js (WASM, véhicule raycast) |
| UI          | DOM + CSS                          |
| Persistance | `localStorage` (meilleurs temps)   |
| IA          | Serveur Python (WebSocket)         |



## Game architecture 

```mermaid
flowchart TB
    subgraph bootstrap["Root"]
        MAIN[Main]
        CONFIG[Config]
    end

    subgraph CORE["Core"]
        LOOP[GameLoop]
        INPUT[InputManager]
        SESSION[RaceSession]
    end

    subgraph session["Physics"]
        PW[PhysicsWorld]
        VC[VehicleController]
    end

    subgraph RENDERING["Rendering"]
        SCENE[SceneManager]
        CAM[CameraController]
        LIGHT[Lighting]
        POST[PostProcessing]
    end

    subgraph CONT["Controllers"]
        CONTROLLER["Controller"]
        HUMAN["HumanController"]
        AI["AIController"]
    end

    subgraph ASSETS["Assets"]
        subgraph CARS["Cars"]
            CARCONSTRUCTOR["CarConstructor"]
            subgraph DATACARS["Data"]
                CAR1["Car 1"]
                CAR2["Car 2"]
            end
        end
        subgraph TRACKS["Tracks"]
            TRACKCONSTRUCTOR["TrackConstructor"]
            subgraph DATATRACKS["Data"]
                TRACK1["Track 1"]
                TRACK2["Track 2"]
            end
        end
    end

    MAIN --> CONFIG
    MAIN -->|"start()"| LOOP
    MAIN --> INPUT
    INPUT --> CONT

    LOOP --> SESSION

    SESSION --> CONT
    SESSION --> ASSETS
    MAIN --> RENDERING

    CONTROLLER --> HUMAN
    CONTROLLER --> AI


    CARCONSTRUCTOR --> CAR1
    CARCONSTRUCTOR --> CAR2
    TRACKCONSTRUCTOR --> TRACK1
    TRACKCONSTRUCTOR --> TRACK2

    SESSION --> VC
    PW --> VC
```


## Couplage des responsabilités

| Module              | Rôle                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------- |
| `main.ts`           | Machine à états UI, cycle de vie des sessions, câblage global                                |
| `RaceSession`       | Frontière simulation/rendu : construit le monde, avance la physique, expose l'état interpolé |
| `Controller`        | Découple l'entrée (humain / IA) de `VehicleController` via `ControlState`                    |
| `TrackConstructor`  | Visuel + colliders + courbe centrale + spawn + progression sur piste                         |
| `Race`              | Règles de course (tours, chrono, delta, records) indépendantes de la physique                |
| `VehicleController` | Seul module qui parle à Rapier pour le véhicule                                              |
| `VehicleView`       | Représentation Three.js synchronisée avec la physique                                        |

## Décor d'Alpine Wilds

Tout est procédural et reproductible : aucun modèle ni image à charger. Le relief se règle dans `landscape`, à la fin de `data/track_5.ts` (gorge, arche, cascade, tracé de la rivière) ; un pont est construit à chaque croisement entre la rivière et la route.

| Module (`src/assets/tracks/`)                      | Rôle                                                                                |
| -------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `MountainEnvironment.ts`                           | Assemble le décor et renvoie les géométries que la voiture peut toucher             |
| `mountain/Terrain.ts`                              | Altitude du sol en tout point, déduite de la route, de la rivière et des falaises   |
| `mountain/RiverPath.ts`, `Waterfall.ts`, `RockWalls.ts` | Tracé de la rivière, trajectoire de la chute, plan des falaises                |
| `mountain/TerrainMesh.ts`                          | Maillage du sol, fin près de la route et de l'eau, grossier sur les sommets         |
| `mountain/RockFaces.ts`, `Roadside.ts`, `Bridges.ts`, `Boulders.ts` | Falaises et arche, accotements, ponts, rochers                     |
| `mountain/Vegetation.ts`, `Scatter.ts`             | Plantation de la forêt et simplification des arbres éloignés                        |
| `mountain/*Material.ts`, `*Textures.ts`            | Shaders et textures, calculées au premier chargement puis réutilisées               |

### Groupes de collision

| Groupe  | Contenu                            | Voiture et roues | Capteurs de l'IA |
| ------- | ---------------------------------- | ---------------- | ---------------- |
| Piste   | Route, barrières, sol de secours   | oui              | oui              |
| Décor   | Terrain, falaises, arche et ponts  | oui              | non              |
| Voiture | Châssis                            | non              | non              |

Les capteurs ignorent le décor pour mesurer uniquement les limites de la piste : modifier un paysage ne change donc pas ce que perçoivent les réseaux déjà entraînés.


## Intégration IA 

```mermaid
flowchart LR
    PY[Serveur Python] -->|Action| RS[RaceSession]
    RS -->|GameState| PY
```

Chaque frame, `RaceSession` peut pousser une observation (position, capteurs raycast, progression) vers `AIController`, qui relaie les actions reçues du serveur externe.


## Manette

La conduite accepte le clavier et les manettes exposées par l’API Gamepad du navigateur.
Les manettes au mapping standard et le profil USB brut PowerA NSW Wired Controller
(`20d6:a713`) sont pris en charge. Après avoir ouvert le jeu, appuyer sur un bouton
avec l’onglet actif pour permettre sa détection. Les menus se sélectionnent à la souris.

Si la PowerA ne répond pas dans Chrome, utiliser **Connecter la manette USB PowerA**
dans le menu principal, puis sélectionner **NSW Wired controller** dans le sélecteur
de Chrome. Cette connexion lit directement les rapports USB via WebHID, même si
l’API Gamepad ne fournit aucune manette. Elle nécessite localhost ou HTTPS.
Le statut indique ensuite si la connexion est ouverte et si des commandes sont reçues.
Les appareils déjà autorisés sont reconnectés automatiquement au prochain chargement.

| Action | PowerA Switch | Xbox |
| --- | --- | --- |
| Tourner | Stick gauche | Stick gauche |
| Accélérer | ZR | RT |
| Freiner / reculer | ZL | LT |
| Frein à main | B (bouton du bas) | A |
| Replacer | Y (bouton de gauche) | B |
| Caméra | A (bouton de droite) | Y |
| Pause / reprendre | + | Start |

La direction est progressive, avec une zone morte de 15 % au centre du stick.
L’accélération et le freinage sont analogiques si les gâchettes de la manette le permettent.


## Conduite 

### Acceleration

Quand tu maintiens ↑, le jeu lit la touche comme un accélérateur numérique à pleine puissance : `throttle = 1`. Ce signal est transmis au contrôleur de la voiture, qui applique une force moteur aux roues motrices via le modèle de véhicule à roues simulées par raycast de Rapier.

La force diminue avec la vitesse. Le code calcule :

`F_moteur = 9200 × (1 − 0,6 × min(1, v / v_max))`

Pour la voiture configurée dans le jeu, `v_{max}=82 m/s`, soit environ **295 km/h**. La force vaut donc 9 200 à l’arrêt, puis baisse progressivement jusqu’à 40 % de cette valeur à la vitesse maximale. Elle est répartie entre les roues motrices, qui sont les deux roues arrière dans cette configuration. Au seuil maximal, le moteur cesse de pousser.

La vitesse obtenue ne vient pas d’une accélération fixée directement : elle résulte de cette force appliquée aux roues, de leur adhérence, de la masse de la voiture (1 000 kg) et de la dynamique du véhicule calculée par Rapier. Le châssis a aussi un amortissement linéaire, qui freine légèrement son mouvement.

En pratique, c’est donc un modèle de conduite simplifié : pas de régime moteur, de vitesses ou de courbe de couple détaillée. La courbe de force est définie dans VehicleController.ts:145, la touche ↑ dans InputManager.ts:36, et les paramètres du véhicule dans car_1.ts:10.







## Backlog : 

- bug sur les virages relevés dérapage trop facile et roues wobble
- Changements d'altitude, des virages inclinés, un saut/une rampe, et un looping ou boost pad si possible. **Contrôle de l'assiette en vol** réglage de l'assiette (tangage) et du roulis en plein vol, à la manière de Trackmania.
- Faire un menu système solaire, l'utilisateur peut choisir la planète et, pour chaque planète, il y aura un stade d'entrainement pour tester la gravité, les mécaniques de jeu etc. et plusieurs circuits dans cet environnement. La dernière track du jeu sera un parcours multi planètes style course arc en ciel Mariokart avec une fin dans le soleil ou trou noir. Surfaces modifiant la vitesse (par exemple, zones à faible adhérence / de terre). 
- Ghost car (meilleur temps) : Enregistrement de la position/rotation toutes les 100ms via un `GhostRecorder`, Stockage dans `localStorage` (format JSON compressé), Replay semi-transparent pendant la course suivante.
- Ajouter un ou deux points de visée (lookahead): direction vers un point sur la courbe centrale 10 /25m devant. Comme ça l'agent voit le virage. (a faire avant le système de checkpoints) 
- **Système de checkpoints :** A mettre dans src/track/Checkpoint.ts. Volumes de déclenchement invisibles ; doivent être franchis dans l'ordre ; chronométrage intermédiaire (écart en temps réel par rapport au record personnel (vert/rouge)). Permettra le respawn si reset (touche R) ou si voiture retournée.
- Musique/Effet sonores
- Cycle jour/nuit 
- Multijoueur avec contact 
