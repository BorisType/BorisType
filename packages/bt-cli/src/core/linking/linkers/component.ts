/**
 * Linker для component пакетов
 * @module linking/linkers/component
 */

import * as fs from "fs";
import * as path from "path";
import { PackageLinker, LinkedPackage, PackageInfo, LinkingContext } from "../types";
import { copyRecursive } from "../utils/copy";
import { copyNodeModulesWithCache } from "../utils/node-modules";
import { writeIfChanged } from "../utils/write";
import { componentInitWithObjects, linkComponentObjects, readNativeJs } from "../component-objects";
import { buildComponentXml, buildComponentJs } from "../generators/component";
import { buildComponentPackageJsonString } from "../generators/package-json";
import { generateFilemapJson } from "../generators/filemap";

/**
 * Linker для component пакетов
 *
 * @remarks
 * Component пакеты:
 * - Помещаются в ./components/<ws:name>
 * - Генерируют spxml/<ws:name>.xml и spxml/<ws:name>.js
 * - Генерируют package.json для компонента
 * - Генерируют .filemap.json (per-module)
 * - НЕ регистрируются в api_ext.xml (своя логика загрузки)
 * - Копируют node_modules
 */
export const componentLinker: PackageLinker = {
  type: "component",

  link(pkg: PackageInfo, ctx: LinkingContext): LinkedPackage {
    const { sourceDir, targetPath, packageJson, rootUrl, projectPath, wsName } = pkg;
    const { distPath, executables, logger, cache, devMode, changedFiles } = ctx;

    const generatedFiles: string[] = [];
    // Используем wsName для имён файлов и директорий
    const componentName = wsName;

    // Полный путь к целевой директории (./components/<ws:name>)
    const fullTargetPath = path.join(distPath, targetPath);

    const spxmlDir = path.join(fullTargetPath, "spxml");
    const entry = pkg.componentObjects && fs.existsSync(path.join(sourceDir, "spxml/component.xml")) ? "component" : componentName;
    const xmlPath = path.join(spxmlDir, `${entry}.xml`);
    const jsPath = path.join(spxmlDir, `${entry}.js`);
    const mainFile = packageJson.main;
    const nativeSource = path.join(sourceDir, "spxml", entry + ".js");
    const hasNativeJs = fs.existsSync(nativeSource);
    let initWithObjects: string | undefined;
    if (pkg.componentObjects) {
      const appInit = hasNativeJs ? readNativeJs(nativeSource) : mainFile ? buildComponentJs(componentName, mainFile, rootUrl) : "";
      initWithObjects = componentInitWithObjects(appInit, rootUrl, pkg.componentObjects.enabled);
    }

    // 1. Копируем файлы пакета
    if (devMode && changedFiles.length > 0) {
      // Инкрементальное копирование — только изменённые файлы
      for (const srcFile of changedFiles) {
        const relativePath = path.relative(sourceDir, srcFile);
        // Пропускаем файлы не из sourceDir (например, из другого пакета)
        if (relativePath.startsWith("..") || (pkg.componentObjects && srcFile === nativeSource)) {
          continue;
        }
        const dstFile = path.join(fullTargetPath, relativePath);
        fs.mkdirSync(path.dirname(dstFile), { recursive: true });
        fs.copyFileSync(srcFile, dstFile);
      }
      logger.success(`  ├─ Copied ${changedFiles.length} changed file(s) to ${targetPath}`);
    } else if (fs.existsSync(sourceDir)) {
      // Полное копирование
      copyRecursive(sourceDir, fullTargetPath, pkg.componentObjects ? nativeSource : undefined);
      logger.success(`  ├─ Copied files to ${targetPath}`);
    }

    // 2. Копируем node_modules (с кэшированием) — только при полной линковке
    if (!devMode) {
      copyNodeModulesWithCache({
        searchDir: projectPath,
        targetDir: fullTargetPath,
        wsName,
        cache,
        logger,
      });
    }

    const xmlExists = fs.existsSync(xmlPath);
    const jsExists = fs.existsSync(jsPath);

    // 4. Генерируем spxml/<name>.xml (только если нет в build/)
    if (!xmlExists) {
      if (!fs.existsSync(spxmlDir)) {
        fs.mkdirSync(spxmlDir, { recursive: true });
      }
      const componentXmlContent = buildComponentXml(componentName);
      if (writeIfChanged(xmlPath, componentXmlContent)) {
        generatedFiles.push(`spxml/${entry}.xml`);
      }
    }

    // 5. Генерируем spxml/<name>.js (только если нет в build/)
    if (pkg.componentObjects && initWithObjects !== undefined) {
      if (!devMode) linkComponentObjects(fullTargetPath, pkg.componentObjects);
      if (writeIfChanged(jsPath, initWithObjects)) generatedFiles.push(`spxml/${entry}.js`);
    } else if (mainFile && !jsExists) {
      if (!fs.existsSync(spxmlDir)) {
        fs.mkdirSync(spxmlDir, { recursive: true });
      }
      const componentJsContent = buildComponentJs(componentName, mainFile, rootUrl);
      if (writeIfChanged(jsPath, componentJsContent)) {
        generatedFiles.push(`spxml/${entry}.js`);
      }
    }

    if (!devMode && generatedFiles.length) logger.success(`  ├─ Generated ${generatedFiles.join(", ")}`);

    // 6. Генерируем package.json для компонента (используем wsName)
    const componentPkgJson = buildComponentPackageJsonString({
      name: wsName,
      version: packageJson.version,
      description: packageJson.description,
      requiresRuntime:
        !pkg.componentObjects ||
        !!mainFile ||
        hasNativeJs ||
        !!packageJson.dependencies?.["@boristype/runtime"] ||
        !!packageJson.devDependencies?.["@boristype/runtime"],
    });
    const pkgJsonPath = path.join(fullTargetPath, "package.json");
    if (writeIfChanged(pkgJsonPath, componentPkgJson)) {
      generatedFiles.push("package.json");
      if (!devMode) {
        logger.success(`  ├─ Generated package.json`);
      }
    }

    // 7. Создаём .filemap.json (per-module)
    if (executables.size > 0) {
      const filemapContent = generateFilemapJson(executables);
      const filemapPath = path.join(fullTargetPath, ".filemap.json");
      if (writeIfChanged(filemapPath, filemapContent)) {
        generatedFiles.push(".filemap.json");
        logger.success(`  ├─ Generated .filemap.json`);
      }
    }

    logger.success(`  └─ Component package linked: ${componentName}`);

    // Компоненты НЕ регистрируются в api_ext.xml
    return {
      info: pkg,
      outputPath: fullTargetPath,
      apiext: undefined,
      generatedFiles,
    };
  },
};
