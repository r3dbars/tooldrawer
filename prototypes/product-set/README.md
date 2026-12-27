# Product photo set · private CPU trial

I have a folder of product photos and one backdrop. I want every product on that backdrop. I can check each label against my original, and I leave with a PNG for each photo.

From the repository root, with the package dependencies installed and the Background Remover models already saved on this computer:

```sh
node prototypes/product-set/run.mjs photos backdrop.jpg results
node --test prototypes/product-set/*.test.mjs
```

It runs offline, one photo at a time, and prints counts. `results/pictures` holds the finished PNGs, `results/cutouts` the transparent ones and `results/receipt.json` the details. Run the same command again to resume. Finished photos are skipped, failed ones are retried and a picture you edited is left alone.

- **ready** means the file saved and no large see-through patch was found inside the product. Still look at the label and edges.
- **check** means the backdrop may show through the product. The remover can leave dark print or fine dots partly clear. Loose hair can also trigger it. Compare the picture with your original.
- **failed** gives the reason. The exit code is 1 if any photo failed.

Pictures keep the size of the original photo. `upscaleEligible` says whether Image Upscaler can open the file. The backdrop is cropped from the center to fit. Nothing adds a shadow, matches the light or repairs a faded label.

The see-through check ignores 9 pixels along the outside edge and flags a cutout when more than 1% of the product is at least a tenth clear. Those numbers come from six pictures, so treat them as a first guess.
