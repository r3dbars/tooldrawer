import test from "node:test";
import assert from "node:assert/strict";
import { otherLanguage, place } from "../src/tools/voice-words.js";
import { voiceParts } from "../src/tools/voice-sentences.js";

test("a script in another language is told apart", () => {
  for (const text of [
    "Je voudrais réserver une table pour deux personnes. Nous arrivons demain soir vers huit heures.",
    "Bonjour, je m'appelle Claire et j'habite à Lyon avec ma famille.",
    "La biblioteca abre a las nueve. Mañana vamos al mercado con mi abuela.",
    "El tren sale a las ocho y llega por la tarde. Lleva agua para el viaje.",
    "Ich habe heute keine Zeit, und das Wetter ist nicht gut.",
    "Buongiorno. Oggi non sono in ufficio, ma torno domani con una torta per tutti.",
    "Je voudrais un café. La cuenta, por favor, que tengo prisa. Ich komme morgen und bringe das Buch mit.",
  ]) assert.equal(otherLanguage(text), true, text);
});

test("English with borrowed words, names and places is not", () => {
  for (const text of [
    "Welcome to the café. Our soup du jour is French onion, and the crème brûlée is fresh.",
    "She has a certain je ne sais quoi, and everyone at the party noticed.",
    "We flew from Los Angeles to Las Vegas, then drove to El Paso and Santa Fe.",
    "Los Angeles, Las Vegas, El Paso, La Jolla, Des Moines, Baton Rouge, San Diego.",
    "Rio de Janeiro, Santiago de Compostela, Aix en Provence, Le Havre, La Paz, Den Haag.",
    "C'est la vie, as they say. The train left without us and we walked home.",
    "Maria de la Cruz met Jean du Pont at the Hôtel de la Paix in Geneva.",
    "Tonight: steak au poivre, coq au vin, pain au chocolat, fresh bread, butter, coffee, wine.",
    "Pour the milk in the pan. Stir for ten minutes, then add the flour.",
    "The El Niño winter brought rain to Peru, and La Niña dried it out again.",
    "Hasta la vista, baby! That line still makes my brother laugh every time.",
    "Mi casa es su casa, said our host, and handed us the keys to the house.",
    "The pros and con artists of the old harbor would die laughing at this.",
    "Order the jalapeño tacos, the piñata cake and a jug of agua fresca for Friday.",
    "Dr. Müller moved from Köln to São Paulo with her son, Jürgen, last spring.",
    "The Kindergarten class sang a German song about the Schadenfreude of cats.",
    "Buy eggs, butter, flour, sugar, salt, vanilla, almonds, cinnamon, two lemons.",
    "Meeting notes: launch moved, budget approved, hiring paused, next review Friday morning.",
    "He ordered tagliatelle al ragù, a glass of vino rosso and an espresso.",
    "Vis-à-vis the coup de grâce: it was a fait accompli, not a faux pas.",
    "The film Que Bonita runs at nine. Tickets are at the door of the Teatro del Sol.",
    "La la la la la, sang the tiny robot, la la la, until morning.",
    "Email support at help.example.com or visit de.example.org for the German page.",
    "Smith et al. found that sleep helps memory. Per the authors, more work is needed.",
    "X y z are the axes. The point p lies on y, and q lies on x.",
    "My phrase book has je ne sais quoi, crème de la crème and bon voyage in it for you.",
  ]) assert.equal(otherLanguage(text), false, text);
});

test("fewer than eight words are too few to tell", () => {
  assert.equal(otherLanguage("Je ne sais pas que faire."), false);
  assert.equal(otherLanguage(""), false);
});

test("a sentence is found in the raw script, whatever its marks and lines", () => {
  const find = (text, index) => {
    const parts = voiceParts(text).map(text => ({ text }));
    return text.slice(...place(text, parts, index));
  };
  const plain = "One is here. Two is here. “Three is here!” Four is here.";
  assert.deepEqual([0, 1, 2, 3].map(i => find(plain, i)), ["One is here.", "Two is here.", "“Three is here!”", "Four is here."]);
  const marked = "# The plan\n\n- **Pack** the bag.\n- Call [the office](https://example.com/the-office).\n\n\n1. Pack the car.\n2. Go   home.";
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(i => find(marked, i)),
    ["The plan", "**Pack** the bag.", "Call [the office](https://example.com/the-office).", "1.", "Pack the car.", "2.", "Go   home."]);
  // The same words again are the second ones, not the first.
  const twice = "Stop here. Go on. Stop here. Go on.", at = place(twice, voiceParts(twice).map(text => ({ text })), 2);
  assert.deepEqual(at, [18, 28]);
});
