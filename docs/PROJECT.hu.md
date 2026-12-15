# Önvezető autó — projektdokumentáció

Rövid összefoglaló arról, mi készült el és hogyan. A részletes terv, a költségvetések és minden
mért szám a [PLAN.md](../PLAN.md) fájlban található; a repositoryban való munka szabályai a
[CLAUDE.md](../CLAUDE.md)-ben.

*Készült 2026. december 14–15-én, az M7 alatt. Az M5 és M6 kilépési számait éjszaka mértük a
bemutató Macen (PLAN.md §5).*

## 1. A termék

Egy autó vezeti magát egy seedből generált városban, a böngészőben. Minden, ami lát és vezet, a
saját kódunk: két kis, kézzel írt neurális háló sima JavaScriptben, a böngészőben tanítva, alattuk
pedig egy geometriai biztonsági réteg. Nincs ML-könyvtár és nincs máshonnan származó, előre
tanított modell. Az egyetlen futásidejű függőség a `three`.

Az oldal dupla kattintással megnyílik (`dist/index.html`, szerver nélkül), és azonnal vezet a
bundle-be fordított súlyokkal. A „Tanítás újra” gomb (vagy a `#train`) élőben lefuttatja a teljes
tanítást, az üres hálótól a vezetni tudó autóig, és az eredményt IndexedDB-ben tárolja.

Mit tehet a látogató:

| Billentyű / művelet | Mit csinál |
|-------------------------|---------------------------------------------------------------------------|
| M | Sofőr váltása: szakértő program → kézi → neurális háló |
| C | Követő vagy pilótafülke-nézet; egérhúzás körbejár, F / L / R gyorsnézetek |
| I | „Amit a mesterséges intelligencia lát”: kamerák, mélységkép, detekciók és a felülnézeti rács |
| Nyilak / WASD, gamepad | Kézi vezetés; az őr fékez akadálynál és piros lámpánál |
| Q / E vagy [ / ] | Irányjelzők (amíg be van kapcsolva, a sávtartó korrekció nem avatkozik be) |
| O | Szabad vezetés: kézi vezetésnél minden védelem kikapcsolva |
| Kattintás a minimapon | Célpont lerakása; az útvonal odatervez, és az autó ott megáll |
| `#w123` | Másik város |

A felhasználói felület magyar; a kód, a kommentek és a dokumentáció angol (ez a dokumentum a
magyar fordítás).

### Az egyetlen szabály

A szimulátor mindent tud: a sávgráfot, minden autót és gyalogost, minden lámpa színét. Ezt a
valós adatot (ground truth) használhatja maga a szimulátor, a szakértő sofőr, a tanító címkék és
a pontozás. Vezetés közben **soha** nem használhatja a percepció, a vezető háló vagy a biztonsági
réteg. A navigáció ismerheti az utcatérképet, mint egy GPS, de csak a következő kanyart, a
sebességhatárt, és egy előttünk lévő lámpás csomópontnál a stopvonal távolságát és a lámpaoszlopok
helyét adja tovább, a lámpa színét soha. A szabályt modulhatárok őrzik: a `perception/`, `driving/`
és `safety/` csak az `nn/`, `sensors/`, `noise.js` modulokat és egymást importálhatja, és ezt a
`test/boundary.test.js` ellenőrzi.

## 2. Felépítés

Moduláris lánc, az a forma, amelyet a kamerás vezetési rendszerek az end-to-end hálók előtt
használtak: percepció felülnézetbe, utána tervező. Itt a tervező is tanult. Kis hálók ezt a formát
percek alatt megtanulják, és minden lépés megjeleníthető és mérhető.

1. **RGB-D kamerák** (széles, lámpa, hátsó; 10 Hz)
2. **Percepciós CNN**: 6 osztály 16 × 16-os ablakonként
3. **Követő**: sebesség, megerősítés három találat után
4. **Felülnézeti rács**: 32 × 32 cella, 4 csatorna
5. **Vezető háló**: kormányszög és célsebesség (a GPS következő kanyarjával, a sebességhatárral és a lámpás stopvonallal)
6. **Biztonsági réteg**: a pálya söprése, ütközésig hátralévő idő
7. **Autó**: kerékpármodell, PID sebességszabályozó

A percepció és a vezetés Web Workerekben fut, így a 3D nézet 60 fps felett marad.

### 2.1 A világ (`src/world/`, `src/sim/`)

- **Város.** Változó méretű háztömbök utcaráccsal, sugárutakkal és körgyűrűvel; járdák padkával,
  sávfelfestések, stopvonalak, zebrák. Az épületmagasságok és a kerületek Perlin-zajból (fBm)
  jönnek, a parkok és utcafák a drón fraktálfa-generátorából. Kb. 45 kereszteződés, ebből 15–17
  lámpás, 230–250 épület. `mulberry32`-vel seedelve, így a `#w2026` mindig ugyanaz a város.
- **Sávgráf.** Sávközépvonalak és kapcsolataik a csomópontokon át; egy teszt több seeden
  ellenőrzi, hogy minden sávból minden sáv elérhető.
- **Forgalom.** Fix ciklusú lámpák csupa-piros fázissal; 30 autó az Intelligent Driver Model
  szerint, csomóponti helyfoglalással; 60 parkoló autó; 50 gyalogos merev részekből álló
  ízülethierarchiával, előremenő kinematikás járásciklussal, zöldnél átkelve.
- **Az autó.** Saját tervezésű low-poly elektromos SUV, kinematikus kerékpármodell és egy
  PID-szabályozó, amely a célsebességből gázt és féket csinál. Fék-, tolató- és irányjelző
  lámpák.
- **Szakértő sofőr.** Pure pursuit a tervezett útvonalon, görbület szerinti sebességprofillal;
  betartja a lámpákat, követési távolságot, elsőbbséget. Valós adatot olvas, ezért csak tanító
  címkék készítésére és viszonyítási alapnak használjuk.
- **Megjelenítés.** Minden instanced, egyetlen közös vertex-színes anyag: a városra 8 rajzolási
  hívás (forgalommal 24), 120 fps 1080p-n a bemutató Macen (a kijelző korlátja).

### 2.2 Szenzorok (`src/sensors/`)

A drónból átvett RGB-D kamerák: színes renderelés plusz egy mélységi menet, három 8 bites
csatornába csomagolva, aszinkron visszaolvasással, hogy a fő szál ne álljon. Egy széles előre néző
kamera (256 × 160), egy keskeny, felfelé döntött lámpakamera (192 × 120) és egy tolatáskor használt
hátsó kamera. Minden kép magával viszi azt a pózt, ahonnan készült. A mélység a mélységbecslést
helyettesíti, ami nem része a projektnek.

### 2.3 Percepciós háló (`src/perception/`)

| Jellemző | Percepciós háló |
|------------------|----------------------------------------------------------------------------------|
| Bemenet | 16 × 16-os ablak, RGB + az ablakhoz viszonyított mélység (4 csatorna) |
| Rétegek | konv. 3×3, 12 szűrő → max-pool → konv. 3×3, 24 szűrő → max-pool → teljesen kapcsolt |
| Kimenet | softmax 6 osztályra: háttér, autó, gyalogos, piros, sárga, zöld lámpa |
| Hiba / optimalizáló | keresztentrópia, SGD momentummal |
| Sebesség | kb. 3 100 ablak/s egy workerben a Macen |

- **Önmagát címkéző adathalmaz.** Kb. 1 200 nézetet renderelünk, a szimulátor minden ablakot
  felcímkéz (a nézetek egyenletesen célozzák az osztályokat; a ritka osztályok eltolt extra
  ablakokat és tükrözött másolatokat kapnak). Egy második kör nehéz negatívokat gyűjt: olyan
  háttérablakokat, amelyeket az első háló elront. Kb. 25 000 folt; a validáció nézetenként van
  szétválasztva, nem foltonként. Validációs pontosság 91,6%.
- **Detekció.** Csúszóablak minden kamera-képen, nem-maximum elnyomás, és minden találat a
  mélységképből kap helyet a világban. Egy detekciónak az osztálya magassági sávjában kell lennie
  (lámpafejek 2,9–5,5 m magasan, autók és emberek az úton).
- **Követő.** Osztály és távolság alapján társítja a detekciókat, három találat után erősít meg
  egy objektumot (mint a drón), és becsüli a sebességét.
- **Felülnézeti rács.** Minden mélységpixel visszavetül a világba, majd egy autóhoz kötött,
  32 × 32-es, 1 m-es cellájú rácsba (28 m előre, 4 m hátra), négy csatornával: festés
  (sávvonalak), magasság (padka, autók, falak), követett objektumok, és hogy a talaj egyáltalán
  látszott-e.

### 2.4 Vezető háló (`src/driving/`)

| Jellemző | Vezető háló |
|------------------|----------------------------------------------------------------------------------|
| Bemenet | a rács (32 × 32 × 4) plusz 12 szám: sebesség, sebességhatár, következő kanyar (one-hot) és távolsága, a legközelebbi lámpa állapota (one-hot) és távolsága, az előttünk haladó autó távolsága és sebessége |
| Rétegek | konv. 8 szűrő, lépésköz 2 → konv. 16 szűrő, lépésköz 2 → a 12 szám hozzáfűzése → 32 egység → 2 egység |
| Kimenet | kormányszög (a teljes kormányzás −1…1-e) és célsebesség (m/s ÷ 20) |
| Hiba | Huber, δ = 0,5, hogy a ritka szélsőséges címkék ne domináljanak |
| Sebesség | 0,24 ms lépésenként a Macen |

A tanítás két lépcsős utánzásos tanulás:

1. **Viselkedésklónozás.** A szakértő vezet, közben az autó rögzíti, amit a saját kamerái adnak
   (rács és számok), és azt, amit a szakértő tett. Véletlenszerűen letérítjük az ívéről, így a
   visszatérés is benne van az adatban. 4 000 bemutatás.
2. **DAgger.** A háló vezet; a szakértő csak felcímkézi, mit tett volna minden olyan helyzetben,
   ahová a háló eljutott (2 000 helyzet); újratanítás mindkét halmazon. Három seeden, forgalomban
   ez a mentéseket (az autó visszahelyezése az útvonalra) 54-ről 23-ra, az ütközéseket 13-ról
   4-re csökkentette, és az egyik seeden egyáltalán megtanította a hálót elindulni álló
   helyzetből.

### 2.5 Biztonsági réteg és őr (`src/safety/`)

Geometria, nem tanulás. Megszámolja az út felett 0,3–1,9 m-rel lévő mélységpontokat, végigsöpör
egy, az autónál kicsit szélesebb sávot a kerekek ívén, a követett autókat és gyalogosokat a
sebességükkel előre mozgatja, és úgy korlátozza a célsebességet, hogy az autó 3 m/s²-tel 2 m-rel
előbb meg tudjon állni; a korlát fölött annyira fékez, amennyire kell, 5 m/s² felett teljesen. A
térkép szerinti lámpás csomópontnál csak akkor engedi át az autót, ha a percepció zöldnek látta a
saját sáv lámpáját.

Ugyanez a réteg fut emberi vezetés alatt is (az **őr**, M6): elveszi a gázt és fékez akadálynál,
piros lámpánál és álló autónál, sávelhagyáskor visszaterel (a sávszéleket a kamera festés- és
padkapontjaiból illeszti), és a hátsó kamerával tolatáskor is véd. A beavatkozásait a HUD naplózza
(„Lassítok: autó előttünk”, „Vészfékezés”). Egy árnyékmód összeveti a háló válaszát az ember
vezetésével.

### 2.6 Rétegkönyvtár (`src/nn/`)

A drón `TinyCNN`-jéből általánosítva: `Conv`, `MaxPool`, `Dense`, `Concat`, softmax-keresztentrópia
és Huber-hiba, SGD momentummal, HWC elrendezésben, egyszer lefoglalt `Float32Array`-eken. A
visszaterjesztés csak a pozitív aktivációjú pool-győzteseket járja be, innen jön a tanítás
sebessége. Numerikus gradiensekkel ellenőrizve, és ugyanazokkal a súlyokkal a `TinyCNN`
kimeneteit adja. A tanítás Blob URL-ből létrehozott workerben fut, így a build `file://`-ról is
működik.

### 2.7 Súlyok (`src/train/`, `src/weights/`)

Az `npm run pretrain` fej nélkül lefuttatja az oldal teljes tanítását, és megírja a
`src/weights/bundled.js` fájlt, amely bekerül a bundle-be (a két hálóra 210 KB). Az oldalon
végzett újratanítás verziózott kulccsal IndexedDB-be kerül; más verziójú vagy alakú készletet
figyelmen kívül hagy, és a beépített súlyokat használja.

## 3. A kód

### 3.1 Technológia

| Rész | Választás | Miért |
|---------------|----------------------------------------|---------------------------------------------|
| Nyelv | Sima JavaScript ES modulok, TypeScript és keretrendszer nélkül | Változtatás nélkül fut a böngészőben, Web Workerben és Node-ban |
| 3D | `three` (az egyetlen futásidejű függőség) | Megjelenítés, kamerák, instanced hálók |
| Neurális hálók | Saját rétegkönyvtár az `src/nn/`-ben | Szabály szerint nincs ML-könyvtár és nincsenek külső súlyok |
| Build | `esbuild`, egy bundle: `dist/app.js` és `dist/index.html` | Dupla kattintással megnyílik `file://`-ról; a workerek forrásszövegként be vannak ágyazva |
| Tesztek | `node:test` az egységtesztekhez, Playwright fej nélküli Chromiummal az oldalhoz | Ugyanazok a kódutak, mint az oldalon, fej nélkül |
| Véletlen | `mulberry32`, mindenhol seedelve | Minden város, adathalmaz és tanítás megismételhető |

Kb. 11 700 sor JavaScript az `src/`-ben és 43 tesztfájl.

### 3.2 Mappaszerkezet

| Mappa | Sor | Tartalom | A szabály melyik oldala |
|------------------|--------:|-------------------------------------------------|------------------------|
| `src/main.js` | 1 970 | Indulás, fázis-állapotgép (`load`, `train`, `run`), a képkocka-ciklus, minden rész összekötése | Mindkettő: csak azt adja át az MI-nek, amit a szabály enged |
| `src/nn/` | 490 | `Network`, rétegek (`Conv`, `MaxPool`, `Dense`, `Concat`), hibafüggvények (softmax-keresztentrópia, Huber), SGD momentummal, mentés és betöltés | MI |
| `src/sensors/` | 490 | RGB-D kamera, a kamerarendszer (képkockánként egy kamera, aszinkron visszaolvasás), pixelek visszavetítése | MI |
| `src/perception/` | 690 | Percepciós háló, ablakok és foltok, detekció, követő, felülnézeti rács, a worker és a futtatója | MI |
| `src/driving/` | 350 | Vezető háló, a bemeneti vektora, a worker és a futtatója, árnyékmód | MI |
| `src/safety/` | 780 | Biztonsági réteg (pálya söprése, sebességkorlát, fékezés), sávelhagyás-korrekció | MI |
| `src/world/` | 1 650 | Városgenerátor, utak, sávgráf, felfestések, épületek, parkok, táblák | Szimulátor (valós adat) |
| `src/sim/` | 2 770 | Autófizika, autó- és gyalogosmodellek, forgalom (IDM), gyalogosok, lámpák, útvonaltervező, szakértő sofőr, ütközések, gyorsított futtató, rossz-sofőr jelenetek | Szimulátor (valós adat) |
| `src/truth/` | 300 | Mit lát egy kamera, ablakcímkék, pontozás | Szimulátor (valós adat) |
| `src/train/` | 670 | Adatgyűjtés, bemutatások, tanítóciklusok, súlytár IndexedDB-ben | Az egyetlen hely, ahol a két oldal találkozik |
| `src/weights/` | (adat) | `bundled.js`, az `npm run pretrain` súlyai | Adat |
| `src/ui/` | 1 010 | HUD, minimap, „Amit a mesterséges intelligencia lát” panel, kamerák, billentyűzet és gamepad, az őr naplója, hátsó nézet | Felület |
| `test/` | 43 fájl | Modulonkénti egységtesztek, az importhatár-teszt, a fej nélküli böngészőteszt | |
| `tools/` | | `pretrain`, `drive-eval`, `bad-driver`, percepciós labor | Az oldal fej nélküli futtatásai |

### 3.3 Az oldal egy képkockája

Az `src/main.js` `loop()` függvénye képkockánként egyszer fut:

1. Az autó egy lépést tesz: aki vezet (szakértő, ember vagy háló), kormányszöget és
   célsebességet vagy pedálállást ad, a biztonsági réteg ezt korlátozhatja, a kerékpármodell
   pedig integrál.
2. A forgalom, a gyalogosok és a lámpák lépnek; a fő nézet kirajzolódik.
3. A kamerarendszer az autó egyik kameráját rendereli (felváltva, kameránként 10 Hz), és
   begyűjti az előző képkockából visszaolvasott képet.
4. Egy új kamerakép az adott kamera percepciós workeréhez kerül. A detekciók egy-két képkockával
   később érkeznek vissza, és a követőbe mennek.
5. Egy új széles kép a felülnézeti rácsba is bekerül, a megerősített követett objektumokkal
   együtt. A biztonsági réteg ugyanezt a rácsot és ugyanezeket az objektumokat olvassa.
6. A rács és a `driving/inputs.js` 12 száma a vezető workerhez megy. A válaszát (kormányszög,
   célsebesség) követi az autó a következő válaszig.
7. Kirajzolódnak a HUD dobozai, az MI-panel és a minimap.

Ebben a ciklusban semmi nem foglal memóriát: a vektorok és tömbök egyszer jönnek létre, és újra
vannak használva.

### 3.4 Hogyan kapcsolódnak a neurális hálók

- **Egy könyvtár, két háló.** Egy háló egy leírás: bemeneti alak, rétegek listája és egy fej.
  A `perception/net.js` és a `driving/net.js` egy-egy ilyen leírást tartalmaz, mást nem:

  ```
  { input: [32, 32, 4], extras: 12,
    layers: [
      { type: 'conv', filters: 8, stride: 2 },
      { type: 'conv', filters: 16, stride: 2 },
      { type: 'concat' },
      { type: 'dense', units: 32 },
      { type: 'dense', units: 2 } ],
    head: { type: 'huber', delta: 0.5 } }
  ```

  A `Network` felépíti a rétegeket, futtatja a `forward`, `backward` és SGD lépést, és a
  súlyokat kerekítve, az alakjukkal együtt menti, így egy elavult készletet elutasít.
- **Workerek.** A `build.mjs` a `perception/worker.js` és a `driving/worker.js` fájlt külön
  csomagolja és szövegként beágyazza; az oldal Blob URL-ből indítja őket, ez az egyetlen mód, ami
  `file://`-ról is működik. Minden workert egy futtató osztály (`PerceptionRunner`,
  `DrivingRunner`) kezel. A pufferek átadódnak, nem másolódnak, és a foglalt worker alatt érkező
  képkocka kimarad, nem áll sorba, így egy válasz sosem régebbi egy képkockánál.
- **A bemenetek argumentumként érkeznek.** A hálók soha nem importálják a szimulátort. A
  `main.js` adja át nekik a kameraképeket, az autó saját sebességét és pózát, a GPS-től pedig a
  következő kanyart, a sebességhatárt és a következő lámpás stopvonalat. A `test/boundary.test.js`
  elbuktatja a buildet, ha a `perception/`, `driving/` vagy `safety/` bármi mást importál.
- **A tanítás útja.** A `train/perception.js` nézeteket renderel és a `truth/`-tól kér címkéket;
  a `train/demos.js` a szakértőt az autó saját kameráin át rögzíti; a `train/driving.js` tanít és
  lefuttatja a DAgger kört. A tanítás ugyanazokban a workerekben fut. A `train/cache.js`
  IndexedDB-be menti az eredményt; a `tools/pretrain.mjs` az egészet fej nélkül futtatja, és
  megírja az `src/weights/bundled.js` fájlt.

### 3.5 Build, tesztek és eszközök

- Az `npm run build` megírja a `dist/index.html` és `dist/app.js` fájlt (a súlyokkal kb. 1 MB).
  Az `npm run dev` mentéskor újrafordít és kiszolgálja az oldalt.
- Az `npm test` futtatja a Node egységteszteket: minden réteg gradiens-ellenőrzése, a könyvtár a
  drón `TinyCNN`-jével összevetve, város-seedek és sávelérhetőség, forgalmi tartósteszt, követő,
  biztonsági megállások, súlytár és az importhatár.
- Az `npm run test:browser` megnyitja a lefordított oldalt fej nélküli Chromiumban, és a
  hash-opcióin át (`#train-quick`, `#drive-quick`, `#perception-quick`, …) végigvezeti,
  a `window.__app`-ot ellenőrizve.
- Az `npm run sim` az egész várost Node-ban futtatja kb. 230-szoros valós sebességgel; a
  `tools/` a fej nélküli kilépési futtatásokat (`drive-eval`, `bad-driver`) és a `pretrain`-t
  tartalmazza.
- GitHub Actions minden pull requesten lefuttatja az egységteszteket és a böngészőtesztet, egy
  Pages workflow pedig közzéteszi a lefordított oldalt.

## 4. Fejlesztési folyamat

### 4.1 A munka szervezése

- **Előbb a terv.** A `PLAN.md` minden kód előtt készült: cél, felépítés, költségvetések, nyolc
  mérföldkő, mindegyik egy tesztfutásból származó számmal mint kilépési feltétellel, kockázatok,
  nyitott kérdések. A nyitott kérdéseket Daviddal döntöttük el, dátummal rögzítve (§9).
- **Átvenni, nem újraírni.** A drón-prototípus (`reference/felderito-dron/`, csak olvasható)
  adta a zajfüggvényeket, az RGB-D kamerát, a CNN-t, az adathalmaz-módszert, a detekciót, a
  tereptárgy-térképet és a buildet. A `CLAUDE.md` minden darab új helyét leírja, és azt is, amit a
  drón már megoldott (visszaolvasás iránya, mélység csomagolása, színtér, `file://`).
- **Issue-k és pull requestek.** Minden mérföldkő egy epic issue (#1–#8); a munkaelemek
  al-issue-k „Done when” listával. Munkaelemenként egy ág és egy pull request, gyakran egymásra
  építve, mindegyik mért számokkal („csak mért számok” szabály).
- **Tesztek.** Node egységtesztek minden modulra (43 tesztfájl: gradiens-ellenőrzés, város-seedek,
  sávok elérhetősége, forgalmi tartósteszt, követő, biztonsági megállások, …), fej nélküli
  Chromium-teszt az oldalra, az importhatár-teszt, és egy gyorsított futtató (`npm run sim`),
  amely az egész várost kb. 230-szoros valós sebességgel futtatja.
- **MI-támogatással.** A kódot Claude Code munkamenetek írták a terv és az issue-k alapján; a
  tervezési döntések, a tesztkörök a bemutató Macen és a merge-ök Davidéi voltak.

### 4.2 Idővonal

| Mérföldkő | Dátum | Mit hozott | Kilépési eredmény |
|----------------|----------|----------------------------------------|----------------------------------|
| Tervezés | dec. 7–9. | `PLAN.md`, a drón CNN Node-alapmérése, nyitott kérdések eldöntve | — |
| M0 Váz | dec. 9–11. | Build, dev szerver, zaj, rétegkönyvtár, RGB-D kamera, tesztek, `#bench` | Gradiens-ellenőrzések rendben; Mac benchmark rögzítve |
| M1 Város | dec. 11. | Utcarács, sávgráf, felfestések, épületek, parkok, minimap | 5 seed, minden sáv elérhető; 120 fps, 8 rajzolási hívás |
| M2 Autó és szakértő | dec. 11–12. | SUV-modell, kerékpár-fizika, kamerák, útvonaltervező, szakértő, futtató | Legnagyobb oldalirányú hiba 0,226 m 10 perc alatt (határ 0,6 m) |
| M3 Forgalom | dec. 12. | Lámpák, IDM-autók, parkoló autók, gyalogosok, ütközések | 30 perc 6 seeden: 0 ütközés, 0 piros, nincs dugó |
| M4 Percepció | dec. 12–13. | Kamerarendszer, adathalmaz, detektor, követő, rács, MI-panel | 30 m-en belül követve autók 89,3%, gyalogosok 93,5% (cél 85%); lámpák 62% (cél 95%, nem teljesült) |
| M5 Tanult vezetés | dec. 13–14. | Bemutatások, vezető háló, DAgger, biztonsági réteg, súlytár, pretrain | Réteggel / nélküle, 3 seed × 20 perc: 1 / 28 ütközés, 11 / 45 piros; a 0 / 0 cél **nem teljesült** |
| M6 Kézi vezetés + őr | dec. 14. | Őr, lámpás csomópontok, HUD-napló, sávtartás, árnyékmód, gamepad, hátsó kamera, lámpák, szabad vezetés, célpontok | Piros lámpa 0/50 és álló autó 0/50 ütközés; átkelő gyalogos 20/50; **3-ból 2 jelenet teljesült** |
| M7 Csiszolás | dec. 14–15. | Pirosnál beragadás javítva, kerékpárosok, szürkület / éjszaka / eső, WebXR pilótafülke, GitHub Pages demó | Alapoldal ~265 s: mentések 17 → 3; kerékpárosok 30 perc × 6 seed, 0 ütközés |

### 4.3 Problémák, amelyeket érdemes megjegyezni

- **A mélység tette működővé a detektort.** Csak színnel az autók 55%-át követte; az ablakhoz
  viszonyított mélység negyedik csatornaként 85%-ra, nézetenként több autóval 87%-ra emelte.
- **A lámpák kicsik.** Egy lámpafej 20–30 m-ről még a keskeny kamerában is pár pixel. A lámpaállapot
  30 m-en belül 62% maradt. Ahelyett, hogy ebben megbíznánk, a GPS megjelöli a lámpás
  csomópontokat (hol vannak, nem milyen színűek), és az őr egy általa látott zöldre vár.
- **Puszta utánzással nem indul el.** Forgalomban a szakértő sokat áll, és a háló, amely azt
  tanulja meg, hogy „az állás állást jósol”, sosem indul el; a DAgger saját helyzetei
  megjavították.
- **Egy lépésnyi mélységhiba.** A `fract()`-tal dekódolt csomagolt mélység egyes pixeleket
  1,57 m-rel közelebbre tett, amitől a biztonsági réteg ok nélkül fékezett; a számjegyek `floor()`
  szerinti dekódolása megoldotta.
- **Hamis dobozok.** A sebességkorlátozó táblákon látott piros lámpákat és a fakoronákban látott
  gyalogosokat az szüntette meg, hogy minden detekció 3D pontjának az osztálya magassági sávjába
  kell esnie (hamis piros lámpafejek 15 m-en belül: 210 → 31).
- **Az autó „visszaugrik”.** Ezek mentések voltak; most egy biztonsági sofőr 1 m eltérésnél
  visszakormányozza a hálót.
- **Ok nélkül áll a pirosnál.** A háló biztonsági rétege még minden követett piros lámpafejnek
  hitt, a tévesen olvasottaknak is, és 40 másodpercig várt. Az javította meg (M7.1), hogy a
  lámpákat csak a térkép lámpás stopvonalainál veszi figyelembe.

## 5. Eredmények

| Mérőszám | Érték | Forrás |
|------------------------------|---------------------------------------------|-------------------------|
| Szakértő teljes forgalomban, 30 perc × 6 seed | 0 ütközés, 0 piros | M3, `npm run sim` |
| Percepció, követve 30 m-en belül | autók 89,3%, gyalogosok 93,5%, lámpaállapot 61,6% | M4, `#perception` |
| DAgger, 3 seed × 180 s forgalomban | mentések 54 → 23, ütközések 13 → 4 | M5.4, `#dagger` |
| A háló vezet forgalomban, 3 seed × 20 perc, réteggel / nélküle | 6,4 / 21,7 km, 1 / 28 ütközés, 11 / 45 piros, oldalirányú hiba 0,03–0,16 / 0,23–0,26 m | M5 kilépés, `npm run drive-eval`, Mac |
| Rossz-sofőr jelenetek, őr bekapcsolva, 50 futás jelenetenként | piros lámpa 0, álló autó 0, átkelő gyalogos 20 ütközés | M6 kilépés, `npm run bad-driver`, Mac |
| Kerékpárosok, 30 perc × 6 seed | 0 szakértői ütközés, 0 kerékpárral | M7.3, `npm run sim -- bikes` |
| Teljes tanítás | 57 perc a felhős konténerben (szoftveres GPU); a Macen még nem futott | `npm run pretrain` |

Mit mutatnak a kilépési számok:

- **A biztonsági réteg működik, de ára van.** Bekapcsolva az ütközések 28-ról 1-re, a piros
  áthajtások 45-ről 11-re csökkennek, de az autó a táv kevesebb mint harmadát teszi meg: túl
  sokat áll (482 mentés, ebből 447 elakadás miatt; 242 beavatkozásának kétharmada piros
  lámpafej miatt volt). A futás még a pirosnál beragadást javító M7.1 előtti kóddal ment; a
  javítás egy rövidebb oldalas teszten az elakadási mentéseket 15-ről 1-re csökkentette. Az
  ütközéseket külön eseményként számoljuk (ugyanazzal a szereplővel 1,5 s-on belüli érintkezések
  egynek számítanak).
- **Az őr megáll lámpánál és autónál, de az elé lépő gyalogosnál még nem megbízhatóan.** A 20
  gyalogos-ütközésnél már teljes erővel fékezett, csak későn (12–47 km/h az érintkezéskor): a
  közvetlenül a sávba lépő embert később látja, mint egy álló autót.

## 6. Futtatás

```
npm install
npm run build          # dist/index.html, dupla kattintásra nyílik
npm run dev            # figyel és kiszolgál: http://localhost:8000
npm test               # Node egységtesztek
npm run test:browser   # fej nélküli Chromium
npm run sim            # az egész város gyorsítva (M3)
npm run pretrain       # teljes tanítás, beépített súlyok
npm run drive-eval     # az M5 kilépési futás
npm run bad-driver     # az M6 kilépési futás
```

A `CLAUDE.md` felsorolja az összes hash-opciót.

## 7. Korlátok és következő lépések

- A mélység a szimulátorból jön, nem pixelekből becsüljük.
- A lámpák olvasása 30 m-en belül a gyenge pont; a térképpel segített őr fedezi.
- A hálók szándékosan aprók; egy pixelből kormányszöget adó háló későbbi kísérlet.
- Az M7 eredményei (PR #130–#134):
  - **Pirosnál beragadás javítva.** A háló biztonsági rétege a lámpákat csak a GPS lámpás
    stopvonalain át olvassa (a saját sáv lámpafeje), a piros várakozás 40-ről 20 s-ra csökkent, és
    a biztonsági sofőr álló helyzetből is visszakormányoz. Kb. 265 szimulált másodperc az
    alapoldalon: piros várakozások 2 → 0, mentések 17 → 3, elakadási mentések 15 → 1.
  - **Kerékpárosok.** 8 kerékpár (`#bikes8`), a lábak két tagból, koszinusztétellel és előremenő
    kinematikával. `npm run sim -- bikes`, 30 perc hat seeden: 0 szakértői ütközés, 0 kerékpárral.
    A detektorban nincs kerékpáros osztály; az őr a mélységi rácsból áll meg egy 30 m-re lévő
    kerékpár előtt.
  - **Szürkület, éjszaka és eső** (`#dusk`, `#night`, `#rain`, N és V billentyű). A nappali
    súlyokkal, követett felismerés 30 m-en belül (autók / gyalogosok / lámpaállapot), 2026-os
    seed, 120 s: nappal 83,9 / 61,1 / 81,1%, szürkületben 58,6 / 57,7 / 73,9%, éjjel
    71,8 / 23,9 / 80,2%, esőben 89,1 / 51,5 / 81,1%. Szürkületben a fény piros lámpafejnek
    látszik; a vegyes körülményekre való újratanítás későbbre marad.
  - **WebXR pilótafülke.** VR gomb, ha a böngésző kínálja az `immersive-vr` módot; nyugvó keret
    (a pilótafülke), gyorsulásból és perdületből számolt vignetta, vízszintes horizont és 30 km/h-s
    kényelmi korlát a szimulátorbetegség ellen. Csak emulált headsettel tesztelve, valódival még
    nem.
  - **Nyilvános demó.** GitHub Pages workflow; https://david030822.github.io/onvezeto-auto/, ha a
    Pages be van kapcsolva.

## 8. Kapcsolódás a tantárgyhoz

Perlin-zaj és fBm (kerületek, épületmagasság), fraktál-fák (parkok és utcafák), az
autószimulátor mint VR-típus (kerékpármodelles autó, pilótafülke-nézet), előremenő kinematika és
ízülethierarchiák (gyalogosok, kerekek, kormányzás), koordináta-transzformációk (kamera → világ →
autó a felülnézeti rácshoz). Lásd `PLAN.md` §8.
