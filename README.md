# King of the Hill — Online Multiplayer (4 Players)

Play the 11×11 4-player **King of the Hill** board game online with friends on separate phones or browsers using 4-letter Room Codes. Empty seats automatically fill with smart AI bots so 2, 3, or 4 friends can play right away.

## Option 1: Play on the Same Wi-Fi (Fastest, 1 Minute)
1. Install [Node.js](https://nodejs.org/) (v18 or newer).
2. Open a terminal inside this folder and run:
   ```bash
   npm install
   npm start
   ```
3. Open `http://localhost:3000` on your computer, or open `http://<YOUR-LOCAL-IP>:3000` on your friends' phones connected to the same Wi-Fi.
4. Tap **Online Room → Create Room**, share the 4-letter code, and tap **Start Online Match**.

## Option 2: Play Anywhere Over the Internet (Free Hosting)
1. Push this folder to a GitHub repository (or upload it to [Render](https://render.com) / [Railway](https://railway.app) / [Glitch](https://glitch.com)).
2. Create a new **Web Service**:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
3. Share the generated `https://...` link with your friends—everyone opens it on their 6.5" phone, joins your 4-letter room code, picks Red / Green / Blue / Yellow, and plays in real time!
