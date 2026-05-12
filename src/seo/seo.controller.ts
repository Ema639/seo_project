import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import { GenerateSeoDto } from './dto/generate-seo.dto';
import { SeoService } from './seo.service';

@Controller('api')
export class SeoController {
  constructor(private readonly seoService: SeoService) {}

  /**
   * POST /api/generate-seo
   *
   * Accepts { product_name, category, keywords } and returns a Server-Sent
   * Events stream.
   *
   * Event types:
   *   event: token  – raw LLM token (streamed incrementally)
   *   event: result – final parsed SeoResult JSON object
   *   event: error  – human-readable error message string
   *
   * Clients should consume the SSE stream and react to each event type.
   */
  @Post('generate-seo')
  @HttpCode(HttpStatus.OK)
  async generateSeo(
    @Body() dto: GenerateSeoDto,
    @Res() res: Response,
  ): Promise<void> {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // disable nginx buffering if present
    res.flushHeaders();

    await this.seoService.streamSeoGeneration(dto, res);
  }
}
