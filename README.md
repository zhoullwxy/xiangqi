# 中国象棋全栈应用

![CI](https://github.com/zhoullwxy/xiangqi/actions/workflows/ci.yml/badge.svg)

## 功能
- 完整中国象棋规则引擎（走法校验、蹩马腿、塞象眼、炮翻山、将帅照面、将军/将死/困毙）
- 人机对战 AI：入门（随机）/ 进阶（Minimax 2层）/ 大师（迭代加深 + Alpha-Beta 剪枝，最高4层）
- 双人对弈、悔棋、重新开始
- 棋谱记录、吃子展示
- MySQL 对局存档、历史对局列表、点击复盘
- Docker Compose 一键部署前端 + 后端 + MySQL

## 技术栈
- 前端：React + TypeScript + Vite + SVG 棋盘
- 规则与 AI：纯 TypeScript
- 后端：Node.js + Express + mysql2
- 数据库：MySQL 8.0（Docker）
- 部署：Docker Compose + Nginx

## 架构
浏览器 → Nginx(8080) → `/api` 代理 → Express(4000) → MySQL(3306)

## 一键启动
```bash
docker compose up -d --build