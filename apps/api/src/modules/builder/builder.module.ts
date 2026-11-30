import { Module } from "@nestjs/common";
import { BuilderController, TranslateController } from "./builder.controller";
import { BuilderService } from "./builder.service";
import { Translator } from "./translator";

@Module({ controllers: [BuilderController, TranslateController], providers: [BuilderService, Translator] })
export class BuilderModule {}
