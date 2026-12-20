import express from "express";
import cors from "cors";
import mysql from "mysql2/promise";

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

const pool = mysql.createPool({
  host: process.env.DB_HOST ?? "127.0.0.1",
  port: Number(process.env.DB_PORT ?? 3307),
  user: process.env.DB_USER ?? "root",
  password: process.env.DB_PASSWORD ?? "rootpass",
  database: process.env.DB_NAME ?? "xiangqi",
  waitForConnections: true,
  connectionLimit: 10,
  allowPublicKeyRetrieval:true,
});
app.get("/api/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err) });
  }
});

app.post("/api/games", async (req, res) => {
  try {
    const { winner = null, status = "playing", moves = [] } = req.body ?? {};
    if (!Array.isArray(moves)) {
      return res.status(400).json({ error: "moves 必须是数组" });
    }
    const [result] = await pool.query(
      "INSERT INTO games (winner, status, moves_json, move_count) VALUES (?, ?, ?, ?)",
      [winner, status, JSON.stringify(moves), moves.length]
    );
    res.json({ ok: true, id: (result as any).insertId });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.get("/api/games", async (_req, res) => {
  try {
    const [rows] = await pool.query(
      "SELECT id, winner, status, move_count, created_at FROM games ORDER BY id DESC LIMIT 50"
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.get("/api/games/:id", async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT * FROM games WHERE id = ?", [req.params.id]);
    const row = (rows as any[])[0];
    if (!row) return res.status(404).json({ error: "not found" });
    res.json(row);
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

const PORT = Number(process.env.PORT ?? 4000);
app.listen(PORT, () => {
  console.log(`API server running: http://localhost:4000`);
});